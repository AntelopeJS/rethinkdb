import assert from "node:assert/strict";
import { r } from "rethinkdb-ts";
import { Schema } from "@antelopejs/interface-database/schema";

import { RunQuery } from "../implementations/rethinkdb";

interface Entry {
  _id: string;
  n: number;
}

const SCHEMA_ID = "test-union-order";
/** Enough rows for the server to answer each side in several batches, which it mixes unless told not to. */
const ROWS = 20_000;
const READS = 3;
const SUITE_TIMEOUT_MS = 60_000;

const table = { fields: { n: "number" }, indexes: {} };
const schema = new Schema<{ first: Entry; second: Entry }>(SCHEMA_ID, {
  first: table,
  second: table,
});

function seed(name: "first" | "second", from: number, to: number) {
  const rows = r.range(from, to).map((n) => ({
    _id: n.coerceTo("string"),
    n,
    tenant_id: "",
    pad: "x".repeat(300),
  }));
  return RunQuery(
    r.db(SCHEMA_ID).table(name).insert(rows, { durability: "soft" }),
  );
}

describe("union", function () {
  this.timeout(SUITE_TIMEOUT_MS);
  const first = schema.instance().table("first");
  const second = schema.instance().table("second");

  beforeEach(async () => {
    await first.delete().run();
    await second.delete().run();
  });
  after(async () => {
    await first.delete().run();
    await second.delete().run();
  });

  it("answers the rows of the first stream, then those of the second", async () => {
    await seed("first", 0, ROWS);
    await seed("second", ROWS, 2 * ROWS);
    for (let read = 0; read < READS; read += 1) {
      const numbers = await first.union(second).key("n").run();
      assert.equal(numbers.length, 2 * ROWS);
      assert.ok(numbers.slice(0, ROWS).every((n) => n < ROWS));
    }
  });

  it("changes() follows both sides, one side a union itself", async () => {
    const feed = first
      .union(second.union(first))
      .filter((entry) => entry.key("n").gt(0))
      .changes();
    const cursor = feed[Symbol.asyncIterator]();
    const next = cursor.next();
    const insert = setInterval(() => {
      void second.insert({ _id: "new", n: 1 }, { conflict: "replace" }).run();
    }, 200);
    try {
      const { value } = await next;
      assert.equal(value?.newValue?._id, "new");
    } finally {
      clearInterval(insert);
      await cursor.return?.();
    }
  });
});
