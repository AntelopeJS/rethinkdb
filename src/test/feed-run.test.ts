import assert from "node:assert/strict";
import { r } from "rethinkdb-ts";
import { Schema } from "@antelopejs/interface-database/schema";
import { RunQuery } from "@antelopejs/interface-rethinkdb";

import { FeedsLeftAfter } from "./running-feeds";

const SCHEMA_ID = "test-feed-run";
const TABLE = "feed_run";
const SETTLE_TIMEOUT_MS = 2000;

const schema = new Schema(SCHEMA_ID, {
  [TABLE]: { fields: { n: "number" }, indexes: {} },
});

function Table() {
  return schema.instance().table(TABLE);
}

describe("Running a change feed to its end", function () {
  this.timeout(3 * SETTLE_TIMEOUT_MS);

  before(async () => {
    await Table().run();
  });

  it("is refused by run(), instead of resolving to no change and leaving the feed open", async () => {
    await assert.rejects(Table().changes().run(), /change feed has no end/);
    await assert.rejects(
      Table().get("n1").changes().run(),
      /change feed has no end/,
    );
    assert.equal(await FeedsLeftAfter(TABLE, SETTLE_TIMEOUT_MS), 0);
  });

  it("is refused by RunQuery of interface-rethinkdb, which stops the feed on the server", async () => {
    const native = r.db(SCHEMA_ID).table(TABLE);
    await assert.rejects(RunQuery(native.changes()), /change feed has none/);
    await assert.rejects(
      RunQuery(native.get("n1").changes({ includeInitial: true })),
      /change feed has none/,
    );
    assert.equal(await FeedsLeftAfter(TABLE, SETTLE_TIMEOUT_MS), 0);
  });
});
