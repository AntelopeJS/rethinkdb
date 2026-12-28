import { mock } from "node:test";
import assert from "node:assert/strict";
import { CROSS_INSTANCE, Schema } from "@antelopejs/interface-database/schema";

import { Logger } from "../utils/logger";

interface Post {
  _id: string;
  shelf: string;
  tags: string[] | string;
  topics: string[] | string;
  reads: number;
}

const TABLE = "posts";
const FEED_TIMEOUT_MS = 10_000;

const schema = new Schema<{ [TABLE]: Post }>("test-index-reads-once", {
  [TABLE]: {
    fields: {
      shelf: "string",
      tags: ["string"],
      topics: ["string"],
      reads: "number",
    },
    indexes: {
      shelf: {},
      tags: { multi: true, crossInstance: true },
      topics: { multi: true },
    },
  },
});

function posts(instanceId?: Parameters<typeof schema.instance>[0]) {
  return schema.instance(instanceId).table(TABLE);
}

function post(_id: string, ...tags: string[]): Post {
  return { _id, shelf: "top", tags, topics: tags, reads: 0 };
}

/** Only a read across instances tells an index declared `crossInstance`, as `tags` is, from another. */
const SCOPES = {
  "one instance": { read: () => posts(), indexes: ["tags"] },
  "every instance": {
    read: () => posts(CROSS_INSTANCE),
    indexes: ["tags", "topics"],
  },
} as const;

describe("Rows read by several entries of an index", () => {
  beforeEach(async () => {
    mock.method(Logger, "Warn", () => undefined);
    await posts().delete().run();
    await posts()
      .insert([post("p1", "a", "a", "b"), post("p2", "b"), post("p3", "z")])
      .run();
  });
  afterEach(() => mock.restoreAll());
  after(async () => {
    await posts().delete().run();
  });

  for (const [scope, { read, indexes }] of Object.entries(SCOPES)) {
    for (const index of indexes) {
      it(`getAll over ${scope} by ${index} answers a row two keys match once`, async () => {
        const ids = await read().getAll(["a", "b"], index).key("_id").run();
        assert.deepEqual(ids.sort(), ["p1", "p2"]);
      });

      it(`between over ${scope} by ${index} answers and counts a row once`, async () => {
        const ids = await read().between(index, "a", "c").key("_id").run();
        assert.deepEqual(ids.sort(), ["p1", "p2"]);
        assert.equal(await read().between(index, "a", "c").count().run(), 2);
      });

      it(`an update over ${scope} by ${index} runs once per row`, async () => {
        const updated = await read()
          .getAll(["a", "b"], index)
          .update((row) => ({ reads: row.key("reads").add(1) }))
          .run();
        assert.equal(updated, 2);
        const reads = await posts().orderBy("_id").key("reads").run();
        assert.deepEqual(reads, [1, 1, 0]);
      });
    }

    it(`getAll over ${scope} answers a row once for a repeated key`, async () => {
      const shelved = await read()
        .getAll(["top", "top"], "shelf")
        .key("_id")
        .run();
      assert.deepEqual(shelved.sort(), ["p1", "p2", "p3"]);
      const found = await read().getAll(["p1", "p1"]).key("_id").run();
      assert.deepEqual(found, ["p1"]);
    });
  }

  it("a delete by a multi index removes each row it matches", async () => {
    assert.equal(await posts().between("tags", "a", "c").delete().run(), 2);
    assert.deepEqual(await posts().key("_id").run(), ["p3"]);
  });

  it("changes() follows a getAll by a multi index", async () => {
    const feed = posts().getAll("new", "tags").changes();
    const cursor = feed[Symbol.asyncIterator]();
    const next = cursor.next();
    const insert = setInterval(() => {
      void posts().insert(post("p4", "new"), { conflict: "replace" }).run();
    }, 200);
    try {
      const { value } = await next;
      assert.equal(value?.newValue?._id, "p4");
    } finally {
      clearInterval(insert);
      await cursor.return?.();
    }
  }).timeout(FEED_TIMEOUT_MS);
});
