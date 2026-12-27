import { expect } from "chai";
import { type Connection, r } from "rethinkdb-ts";
import { Schema } from "@antelopejs/interface-database/schema";

import { AdminConnection, CLIENT_DATABASE } from "./fixture";

const TABLE = "index_reads";

interface Person {
  _id: string;
  name: string;
  age: number;
  tags: string[];
  friends: string[];
  likes: string[];
  digest: unknown;
  source: unknown;
}

const ACCENTED_ID = "é".repeat(63);
const LONGEST_ID = "k".repeat(127);
const DIGEST = Buffer.from("digest");

let connection: Connection;
let schema: Schema<{ [TABLE]: Person }>;

function People() {
  return schema.instance().table(TABLE);
}

function Ids(rows: { _id: string }[]): string[] {
  return rows.map((row) => row._id).sort();
}

describe("reading an external table through its declared indexes", () => {
  before(async () => {
    connection = await AdminConnection();
    const db = r.db(CLIENT_DATABASE);
    await db.tableCreate(TABLE).run(connection);
    const table = db.table(TABLE);
    await table
      .indexCreate("lowered", [r.row("name").downcase(), r.row("age")])
      .run(connection);
    await table.indexCreate("tags", { multi: true }).run(connection);
    await table.indexCreate("digest").run(connection);
    await table.indexWait().run(connection);
    await table
      .insert([
        {
          id: "p1",
          name: "Ada",
          age: 3,
          tags: ["x", "y"],
          friends: ["p2", "p2", null, "p3", "z".repeat(200), "a\0b"],
          likes: ["x", "y"],
          address: { city: "Paris" },
        },
        { id: "p2", name: "Bob", age: 4, tags: [], address: { city: "Lyon" } },
        { id: "p3", name: "Cy", age: 5 },
        { id: ACCENTED_ID, friends: [LONGEST_ID], digest: DIGEST },
        { id: LONGEST_ID, friends: [ACCENTED_ID], source: DIGEST },
      ])
      .run(connection);
    schema = new Schema("erp_index_reads", {
      [TABLE]: {
        fields: {
          _id: "string",
          name: "string",
          age: "number",
          tags: "string[]",
          friends: "string[]",
          likes: "string[]",
          address: "object",
          digest: "any",
          source: "any",
        },
        indexes: {
          name_age: { fields: ["name", "age"] },
          city: { fields: ["address.city"] },
          name_city: { fields: ["name", "address.city"] },
          tags: { multi: true },
          digest: {},
        },
      },
    });
  });

  after(async () => {
    await r.db(CLIENT_DATABASE).tableDrop(TABLE).run(connection);
    await connection.close();
  });

  it("does not read through an index of computed values as if it held the plain fields", async () => {
    const rows = await People()
      .getAll([["Ada", 3]], "name_age")
      .run();
    expect(Ids(rows)).to.deep.equal(["p1"]);
  });

  it("reads a dotted field at its nested value, not a top-level key named address.city", async () => {
    expect(Ids(await People().getAll("Paris", "city").run())).to.deep.equal([
      "p1",
    ]);
    expect(
      Ids(
        await People()
          .getAll([["Bob", "Lyon"]], "name_city")
          .run(),
      ),
    ).to.deep.equal(["p2"]);
  });

  it("sorts by a multi index with each row once, not once per element", async () => {
    expect(Ids(await People().orderBy("tags").run())).to.deep.equal([
      LONGEST_ID,
      "p1",
      "p2",
      "p3",
      ACCENTED_ID,
    ]);
  });

  it("looks up a list holding null, a repeated key and a key too long to store, each row once", async () => {
    const found = await People()
      .get("p1")
      .lookup(People(), "friends", "_id")
      .run();
    expect(Ids(found.friends)).to.deep.equal(["p2", "p3"]);
  });

  for (const [from, to] of [
    [LONGEST_ID, ACCENTED_ID],
    [ACCENTED_ID, LONGEST_ID],
  ]) {
    it(`looks up a key as long as the server stores, ${to.slice(0, 2)}…`, async () => {
      const found = await People()
        .get(from)
        .lookup(People(), "friends", "_id")
        .run();
      expect(Ids(found.friends)).to.deep.equal([to]);
    });
  }

  it("looks up a binary key of a secondary index", async () => {
    const found = await People()
      .get(LONGEST_ID)
      .lookup(People(), "source", "digest")
      .run();
    expect(found).to.have.nested.property("source._id", ACCENTED_ID);
  });

  it("looks up a row that several keys of a multi index match once", async () => {
    const found = await People()
      .get("p1")
      .lookup(People(), "likes", "tags")
      .run();
    expect(Ids(found.likes)).to.deep.equal(["p1"]);
  });
});
