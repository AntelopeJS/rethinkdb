import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database";

import { SelectionQuery } from "../implementations/database/selection";
import type { QueryStage } from "../implementations/database/utils";

interface Item {
  _id: string;
  value?: string | number | boolean | null | Date | number[] | { size: number };
  rank?: number;
  tags?: string[];
  done?: boolean;
}

interface Selectable {
  build(): QueryStage[];
}

/** One value of each type the server sorts, in its order; a row without the field comes first. */
const VALUES: Array<Item["value"]> = [
  [1],
  false,
  null,
  -1,
  { size: 1 },
  new Date(-1),
  "",
];
const PAGE_SIZE = 50;

const schema = new Schema<{ items: Item }>("test-indexed-pages", {
  items: {
    fields: { rank: "number", tags: ["string"], done: "boolean" },
    indexes: {
      value: {},
      value_rank: { fields: ["value", "rank"] },
      tags: { multi: true },
      done: {},
    },
  },
});

function items() {
  return schema.instance().table("items");
}

function readsIndex(query: Selectable): boolean {
  const context = SelectionQuery.newContext();
  const term = SelectionQuery.decode(query.build(), context).buildTerm();
  return JSON.stringify(term).includes('__i"');
}

describe("The first rows of one instance sorted by an index", () => {
  before(async () => {
    await items().delete().run();
    await items()
      .insert([
        ...VALUES.map((value, position) => ({
          _id: `${position}`,
          value,
        })).reverse(),
        { _id: "absent" },
      ])
      .run();
  });
  after(async () => {
    await items().delete().run();
  });

  it("hold the values of every type, in the server's order of types", async () => {
    const ascending = ["absent", ...VALUES.keys()].map(String);
    const page = (direction: "asc" | "desc") =>
      items().orderBy("value", direction).slice(0, PAGE_SIZE).key("_id").run();
    assert.deepEqual(await page("asc"), ascending);
    assert.deepEqual(await page("desc"), [...ascending].reverse());
  });

  it("answer a cursor, and a query that nests them in a value", async () => {
    const page = items().orderBy("value").slice(0, 2).key("_id");
    const iterated: string[] = [];
    for await (const id of page) {
      iterated.push(id);
    }
    assert.deepEqual(iterated, ["absent", "0"]);
    const nested = await items()
      .getAll("0")
      .map(() => ({ page }))
      .run();
    assert.deepEqual(nested, [{ page: ["absent", "0"] }]);
  });

  it("are read from the index, unlike any other read of the sort", () => {
    const sorted = items().orderBy("value", "desc");
    assert.ok(readsIndex(sorted.slice(0, 1000)));
    const inMemory = {
      "every row": sorted,
      "a page past the thousandth row": sorted.slice(1, 1000),
      "every row from an offset": sorted.slice(1),
      "a count": sorted.count(),
      "a filter after the sort": sorted
        .filter((item) => item.key("rank").eq(1))
        .slice(0, 2),
      "a filter before the sort": items()
        .filter((item) => item.key("rank").eq(1))
        .orderBy("value")
        .slice(0, 2),
      "a write to the page": sorted.slice(0, 2).update({ rank: 1 }),
      "a field without an index": items().orderBy("rank").slice(0, 2),
      "an index of several fields": items().orderBy("value_rank").slice(0, 2),
      "a multi index": items().orderBy("tags").slice(0, 2),
      "a boolean field": items().orderBy("done").slice(0, 2),
    } satisfies Record<string, Selectable>;
    for (const [name, query] of Object.entries(inMemory)) {
      assert.ok(!readsIndex(query), name);
    }
  });
});
