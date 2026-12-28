import { expect } from "chai";
import { type Connection, r } from "rethinkdb-ts";
import { Schema } from "@antelopejs/interface-database/schema";

import { AdminConnection, CLIENT_DATABASE, WRITER_USER } from "./fixture";

const TABLE = "reads_once";

interface Person {
  _id: string;
  age: number;
  tags: string[] | string;
}

let connection: Connection;
let schema: Schema<{ [TABLE]: Person }>;

function People() {
  return schema.instance().table(TABLE);
}

function Ids(rows: { _id: string }[]): string[] {
  return rows.map((row) => row._id).sort();
}

describe("rows of an external table read by several entries of an index", () => {
  before(async () => {
    connection = await AdminConnection();
    const db = r.db(CLIENT_DATABASE);
    await db.tableCreate(TABLE).run(connection);
    const table = db.table(TABLE);
    await table.grant(WRITER_USER, { read: true, write: true }).run(connection);
    await table.indexCreate("tags", { multi: true }).run(connection);
    await table.indexWait().run(connection);
    await table
      .insert([
        { id: "p1", age: 3, tags: ["x", "y"] },
        { id: "p2", age: 4, tags: [] },
      ])
      .run(connection);
    schema = new Schema("erp_reads_once", {
      [TABLE]: {
        fields: { _id: "string", age: "number", tags: "string[]" },
        indexes: { tags: { multi: true } },
      },
    });
  });

  after(async () => {
    await r.db(CLIENT_DATABASE).tableDrop(TABLE).run(connection);
    await connection.close();
  });

  it("getAll answers a row two keys match once", async () => {
    const rows = await People().getAll(["x", "y"], "tags").run();
    expect(Ids(rows)).to.deep.equal(["p1"]);
  });

  it("between answers a row two entries match once", async () => {
    const rows = await People().between("tags", "a", "z").run();
    expect(Ids(rows)).to.deep.equal(["p1"]);
  });

  it("getAll answers a row once for a repeated key", async () => {
    const rows = await People().getAll(["p1", "p1"]).run();
    expect(Ids(rows)).to.deep.equal(["p1"]);
  });

  it("writes the rows a multi index selects, through the index and after a filter", async () => {
    const tagged = () => People().getAll(["x", "y"], "tags");
    expect(await tagged().update({ age: 30 }).run()).to.equal(1);
    const aged = tagged().filter((person) => person.key("age").eq(30));
    expect(await aged.update({ age: 3 }).run()).to.equal(1);
  });
});
