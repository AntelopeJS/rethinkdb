import { expect } from "chai";
import { type Connection, r } from "rethinkdb-ts";
import { Schema } from "@antelopejs/interface-database/schema";

import { AdminConnection, CLIENT_DATABASE, WRITER_USER } from "./fixture";

const TABLE = "number_keys";
const KEYS = [-3, 0.1, 1, 1e-7, 1e21];

let connection: Connection;
let schema: Schema<{ [TABLE]: { _id: string; label: string } }>;

function Rows() {
  return schema.instance().table(TABLE);
}

describe("an external table keyed by numbers", () => {
  before(async () => {
    connection = await AdminConnection();
    const db = r.db(CLIENT_DATABASE);
    await db.tableCreate(TABLE).run(connection);
    await db
      .table(TABLE)
      .grant(WRITER_USER, { read: true, write: true })
      .run(connection);
    await db
      .table(TABLE)
      .insert(KEYS.map((id) => ({ id, label: "seeded" })))
      .run(connection);
    schema = new Schema("erp_number_keys", {
      [TABLE]: { fields: { _id: "string", label: "string" }, indexes: {} },
    });
  });

  after(async () => {
    await r.db(CLIENT_DATABASE).tableDrop(TABLE).run(connection);
    await connection.close();
  });

  it("gets each row by the _id a list answered, an exponent included", async () => {
    const listed = await Rows().run();
    expect(listed).to.have.length(KEYS.length);
    for (const row of listed) {
      expect(await Rows().get(row._id).run()).to.deep.equal(row);
    }
  });

  it("filters on the text of a key, not on the stored number", async () => {
    const rows = await Rows()
      .filter((row) => row.key("_id").eq("1"))
      .run();
    expect(rows).to.deep.equal([{ _id: "1", label: "seeded" }]);
  });

  it("writes every row a filter selects, not only those whose key prints without an exponent", async () => {
    const updated = await Rows()
      .filter((row) => row.key("label").eq("seeded"))
      .update({ label: "edited" })
      .run();
    expect(updated).to.equal(KEYS.length);
  });

  it("finds nothing for a key past the largest number, rather than failing", async () => {
    expect(await Rows().get("1e999").run()).to.equal(undefined);
  });
});
