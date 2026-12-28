import { expect } from "chai";
import { type Connection, r } from "rethinkdb-ts";
import { Schema } from "@antelopejs/interface-database/schema";

import { WaitForSchemaReady } from "../implementations/database/schema";
import { AdminConnection, CLIENT_DATABASE, WRITER_USER } from "./fixture";

const TABLE = "array_keys";

interface Reading {
  _id: string;
  n: number;
}

const KEYS = {
  "a boolean": ["probe", true],
  "a date": ["probe", r.ISO8601("2026-01-02T03:04:05.678+02:00")],
  "a date inside a list": ["probe", [r.epochTime(1.5), false]],
};
/** Text that parses as a list, and holds something no key of the table is. */
const NO_KEYS = [
  '["probe",{"$reql_type$":"TIME","epoch_time":[15,["array_keys"]],"timezone":"+00:00"}]',
  '["probe",{"$reql_type$":"TIME","epoch_time":1.5,"timezone":[177,[5]]}]',
  '["probe",{"$reql_type$":"TIME","epoch_time":1.5}]',
  '["probe",{"a":1}]',
  '["probe",null]',
];

let connection: Connection;
let schema: Schema<{ [TABLE]: Reading }>;

function Readings() {
  return schema.instance().table(TABLE);
}

async function Seed() {
  const table = r.db(CLIENT_DATABASE).table(TABLE);
  await table.delete().run(connection);
  await table
    .insert(Object.values(KEYS).map((id, n) => ({ id, n })))
    .run(connection);
}

describe("array keys of an external table that hold a boolean or a date", () => {
  before(async () => {
    connection = await AdminConnection();
    const db = r.db(CLIENT_DATABASE);
    await db.tableCreate(TABLE).run(connection);
    const table = db.table(TABLE);
    await table.grant(WRITER_USER, { read: true, write: true }).run(connection);
    await Seed();
    schema = new Schema("erp_array_keys", {
      [TABLE]: { fields: { _id: "string", n: "number" }, indexes: {} },
    });
    await WaitForSchemaReady("erp_array_keys");
  });

  beforeEach(Seed);

  after(async () => {
    await r.db(CLIENT_DATABASE).tableDrop(TABLE).run(connection);
    await connection.close();
  });

  for (const [n, name] of Object.keys(KEYS).entries()) {
    it(`reads and writes the row of a key that holds ${name} by its _id`, async () => {
      const [row] = await Readings()
        .filter((reading) => reading.key("n").eq(n))
        .run();
      expect(await Readings().get(row._id).run()).to.deep.equal(row);
      expect(
        await Readings()
          .filter((reading) => reading.key("n").eq(n))
          .update({ n: 10 })
          .run(),
      ).to.equal(1);
      expect(await Readings().get(row._id).delete().run()).to.equal(1);
      expect(await Readings().count().run()).to.equal(2);
    });
  }

  it("inserts under a key that holds a boolean, and answers it", async () => {
    const _id = '["new",false]';
    expect(await Readings().insert({ _id, n: 5 }).run()).to.deep.equal([_id]);
    expect(await Readings().get(_id).key("n").run()).to.equal(5);
  });

  it("finds nothing for text that is no key, and never runs what it holds", async () => {
    for (const text of NO_KEYS) {
      expect(await Readings().get(text).run()).to.equal(undefined);
    }
  });
});
