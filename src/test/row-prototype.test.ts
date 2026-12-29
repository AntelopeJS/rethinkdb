import assert from "node:assert/strict";
import { r } from "rethinkdb-ts";
import { Schema } from "@antelopejs/interface-database/schema";
import { RunQuery } from "@antelopejs/interface-rethinkdb";

const SCHEMA_ID = "test-row-prototype";
const STORED = `{"_id":"row","tenant_id":"","name":"stored","__proto__":{"isAdmin":true}}`;

interface Row {
  _id: string;
  name: string;
  isAdmin?: boolean;
}

const schema = new Schema<{ rows: Row }>(SCHEMA_ID, {
  rows: { fields: { name: "string" }, indexes: {} },
});

function Rows() {
  return schema.instance().table("rows");
}

describe("A stored row with a __proto__ field", () => {
  before(async () => {
    await Rows().run();
    await RunQuery(r.db(SCHEMA_ID).table("rows").insert(r.json(STORED)));
  });
  after(async () => {
    await Rows().delete().run();
  });

  it("is read with it as a field, never as the prototype of the row", async () => {
    const read: (Row | undefined)[] = [
      await Rows().get("row").run(),
      ...(await Rows().run()),
    ];
    for await (const row of Rows()) {
      read.push(row);
    }
    const nested = await Rows()
      .map((row) => ({ rows: [row] }))
      .run();
    read.push(...nested[0].rows);
    assert.equal(read.length, 4);
    for (const row of read) {
      assert.equal(row?.name, "stored");
      assert.equal(row.isAdmin, undefined);
      assert.ok(Object.hasOwn(row, "__proto__"));
    }
  });
});
