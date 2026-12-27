import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database";
import { CloseCursor, ReadCursor } from "@antelopejs/interface-database/query";

import { FeedsLeftAfter } from "./running-feeds";

const REQ_ID = Number.MAX_SAFE_INTEGER - 1;
const SETTLE_TIMEOUT_MS = 2000;
const TABLE = "close_while_opening_feed";

const schema = new Schema("test-cursor-close-while-opening", {
  [TABLE]: { fields: { n: "number" }, indexes: {} },
});
const feed = schema.instance("default").table(TABLE);

function SettlesWithin(pending: Promise<unknown[]>, ms: number) {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    const settle = () => {
      clearTimeout(timer);
      resolve(true);
    };
    pending.then(settle, settle);
  });
}

describe("CloseCursor while the first read opens the cursor", function () {
  this.timeout(3 * SETTLE_TIMEOUT_MS);

  before(async () => {
    await schema.createInstance("default").run();
  });

  after(async () => {
    await CloseCursor(REQ_ID);
    await schema.destroyInstance("default").run();
  });

  it("Ends the first read of a change feed with an empty batch and stops the feed", async () => {
    const read = ReadCursor(REQ_ID, feed.changes().build());
    await CloseCursor(REQ_ID);
    assert.equal(
      await SettlesWithin(read, SETTLE_TIMEOUT_MS),
      true,
      "a CloseCursor that ignores a cursor still opening leaves its feed read pending",
    );
    assert.deepEqual(await read, []);
    assert.equal(
      await FeedsLeftAfter(TABLE, SETTLE_TIMEOUT_MS),
      0,
      "a CloseCursor that drops a cursor still opening without closing it leaves its feed running",
    );
  });
});
