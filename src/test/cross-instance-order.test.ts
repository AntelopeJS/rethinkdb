import { mock } from "node:test";
import assert from "node:assert/strict";
import {
  CROSS_INSTANCE,
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { Logger } from "../utils/logger";

interface Meta {
  shelf?: string | null;
}

interface Item {
  _id: string;
  n: number;
  category?: string | null;
  rank?: number | null;
  meta?: Meta | string;
}

const TABLE = "items";

/** One table whose indexes serve `CROSS_INSTANCE`, and one whose do not. */
function definition(crossInstance: boolean): SchemaDefinition {
  return {
    [TABLE]: {
      fields: { n: "number", category: "string", rank: "number", meta: "any" },
      indexes: {
        category: { crossInstance },
        shelf: { fields: ["meta.shelf"], crossInstance },
        pair: { fields: ["category", "rank"], crossInstance },
      },
    },
  };
}

const ROWS: Item[] = [
  { _id: "1", n: 0, category: "b", rank: 1, meta: { shelf: "x" } },
  { _id: "2", n: 0, category: null, rank: 1, meta: { shelf: null } },
  { _id: "3", n: 0 },
  { _id: "4", n: 0, category: "a", rank: null, meta: { shelf: "w" } },
];
const FULL_ROWS = ROWS.filter((row) => row.category);
const LACKING = {
  category: ["2", "3"],
  shelf: ["2", "3"],
  pair: ["2", "3", "4"],
};
const FEED_TIMEOUT_MS = 10_000;

describe("orderBy by an index across instances", () => {
  const schemas = {
    flagged: new Schema<{ [TABLE]: Item }>(
      "test-cross-order",
      definition(true),
    ),
    unflagged: new Schema<{ [TABLE]: Item }>(
      "test-cross-order-scan",
      definition(false),
    ),
  };
  const items = schemas.flagged.instance(CROSS_INSTANCE).table(TABLE);

  async function reset(rows: Item[]) {
    for (const schema of Object.values(schemas)) {
      await schema.instance().table(TABLE).delete().run();
      await schema.instance().table(TABLE).insert(rows).run();
    }
  }

  beforeEach(async () => {
    mock.method(Logger, "Warn", () => undefined);
    await reset(ROWS);
  });
  afterEach(() => mock.restoreAll());
  after(() => reset([]));

  for (const [index, lacking] of Object.entries(LACKING)) {
    it(`keeps the rows ${index} leaves out: first, or last when descending`, async () => {
      const held = ROWS.length - lacking.length;
      const up = await items.orderBy(index).key("_id").run();
      assert.deepEqual(up.slice(0, lacking.length), lacking);
      const down = await items.orderBy(index, "desc").key("_id").run();
      assert.deepEqual(down.slice(held), lacking);
      assert.deepEqual(up.slice(lacking.length), down.slice(0, held).reverse());
    });
  }

  it("answers the order a scan answers, whatever the crossInstance flag", async () => {
    const scanned = schemas.unflagged.instance(CROSS_INSTANCE).table(TABLE);
    for (const rows of [ROWS.slice(0, 1).concat(ROWS.slice(2)), FULL_ROWS]) {
      await reset(rows);
      for (const direction of ["asc", "desc"] as const) {
        assert.deepEqual(
          await items.orderBy("category", direction).key("_id").run(),
          await scanned.orderBy("category", direction).key("_id").run(),
        );
      }
    }
  });

  it("pages over the rows the index leaves out", async () => {
    const pages = [0, 2].map((start) =>
      items.orderBy("category").slice(start, 2).key("_id").run(),
    );
    assert.deepEqual((await Promise.all(pages)).flat(), ["2", "3", "4", "1"]);
  });

  it("updates the first rows of the order, one without the field included", async () => {
    const updated = await items
      .orderBy("category", "desc")
      .slice(0, 3)
      .update({ n: 1 })
      .run();
    assert.equal(updated, 3);
  });

  it("changes() follows the first rows of the index", async () => {
    const feed = items.orderBy("category").slice(0, 1).changes();
    const cursor = feed[Symbol.asyncIterator]();
    const next = cursor.next();
    const insert = setInterval(() => {
      void schemas.flagged
        .instance()
        .table(TABLE)
        .insert({ _id: "0", n: 0, category: "A" }, { conflict: "replace" })
        .run();
    }, 200);
    try {
      const { value } = await next;
      assert.equal(value?.newValue?._id, "0");
    } finally {
      clearInterval(insert);
      await cursor.return?.();
    }
  }).timeout(FEED_TIMEOUT_MS);
});
