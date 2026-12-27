import assert from "node:assert/strict";
import { r } from "rethinkdb-ts";
import { Schema } from "@antelopejs/interface-database/schema";

import { AdminConnection } from "../test-external/fixture";

interface Entry {
  _id: string;
  ref: string;
}

const READER = "test-nested-readiness-reader";
const LATE = ["union", "value", "cursor"].map(
  (use) => `test-nested-readiness-${use}`,
);

function Register(schemaId: string) {
  return new Schema<{ entries: Entry }>(schemaId, {
    entries: { fields: { ref: "string" }, indexes: {} },
  })
    .instance()
    .table("entries");
}

async function DropLate() {
  const connection = await AdminConnection();
  try {
    const existing = await r.dbList().run(connection);
    for (const name of LATE.filter((late) => existing.includes(late))) {
      await r.dbDrop(name).run(connection);
    }
  } finally {
    await connection.close();
  }
}

describe("A query that reads a second schema still initializing", function () {
  this.timeout(20_000);
  const reader = Register(READER);

  before(async () => {
    await DropLate();
    await reader.insert({ _id: "1", ref: "x" }).run();
  });
  after(async () => {
    await reader.delete().run();
    await DropLate();
  });

  it("waits for it in a union, a mapped value and a cursor, instead of failing on its missing database", async () => {
    const [union, value, cursor] = LATE;
    assert.equal((await reader.union(Register(union)).run()).length, 1);
    const late = Register(value);
    assert.deepEqual(await reader.map(() => ({ found: late.count() })).run(), [
      { found: 0 },
    ]);
    const read: string[] = [];
    for await (const row of reader.union(Register(cursor))) {
      read.push(row._id);
    }
    assert.deepEqual(read, ["1"]);
  });
});
