import { mock } from "node:test";
import assert from "node:assert/strict";
import { TermType } from "rethinkdb-ts/lib/proto/enums";
import {
  CROSS_INSTANCE,
  Schema,
  type ValueProxy,
} from "@antelopejs/interface-database";

import { Logger } from "../utils/logger";
import { SelectionQuery } from "../implementations/database/selection";
import type { QueryStage } from "../implementations/database/utils";

interface Task {
  _id: string;
  rank: number;
  state: string;
  title: string | number;
  label?: string | number | null | string[] | Buffer;
  note?: string | null;
}

interface Selectable {
  build(): QueryStage[];
}

const TASKS_SCHEMA_ID = "test-filtered-sorts";
const TASKS = "tasks";
const TASK_COUNT = 200;
const TASK_RANKS = 5;
const STATES = ["open", "closed", "late"];
const LABELS = ["Ada", "bob", 5, null, ["Ada"], Buffer.from("Ada")];
const TASK_PAGE_SIZE = 7;
/** Multiplies a position into an `_id` order unlike the order of insertion. */
const TASK_SHUFFLE = 7;
/** Sorts last, holds a title no text function reads, and is the only one with a note. */
const LAST_TASK: Task = {
  _id: "last",
  rank: TASK_RANKS,
  state: "open",
  title: 5,
  note: "last",
};

const taskSchema = new Schema<{ [TASKS]: Task }>(TASKS_SCHEMA_ID, {
  [TASKS]: {
    fields: { rank: "number", state: "string", title: "string", label: "any" },
    indexes: { title: {}, note: { crossInstance: true } },
  },
});

type Predicate = typeof isOpen;

const isOpen = (task: ValueProxy<Task>) => task.key("state").eq("open");
/** Keeps the rows `isOpen` does, in a shape that only runs after the sort. */
const isOpenAfterSort = (task: ValueProxy<Task>) => isOpen(task).eq(true);

function tasks() {
  return taskSchema.instance().table(TASKS);
}

function everyTask() {
  return taskSchema.instance(CROSS_INSTANCE).table(TASKS);
}

function ranked() {
  return tasks().orderBy("rank");
}

/** Whether the rows the sort by rank reads, and the rows it answers, go through a filter that names `text`. */
function filtersAroundSort(query: Selectable, text = "open"): boolean[] {
  const context = SelectionQuery.newContext();
  const term = SelectionQuery.decode(query.build(), context).buildTerm();
  return JSON.stringify(term)
    .split(JSON.stringify([TermType.ASC, ["rank"]]))
    .map((side) => side.includes(JSON.stringify(text)));
}

/** Updates the first page of the ranked tasks `predicate` keeps, and answers the ids of the updated tasks. */
async function writeToPage(predicate: Predicate): Promise<string[]> {
  await tasks().update({ note: "" }).run();
  await ranked()
    .filter(predicate)
    .slice(0, TASK_PAGE_SIZE)
    .update({ note: "seen" })
    .run();
  return tasks()
    .filter((task) => task.key("note").eq("seen"))
    .orderBy("_id")
    .key("_id")
    .run();
}

async function seedTasks() {
  await tasks().delete().run();
  await tasks()
    .insert([
      ...Array.from({ length: TASK_COUNT }, (_, position) => ({
        _id: String((position * TASK_SHUFFLE) % TASK_COUNT).padStart(3, "0"),
        rank: position % TASK_RANKS,
        state: STATES[position % STATES.length],
        title: "title",
        label: LABELS[position % LABELS.length],
      })),
      LAST_TASK,
    ])
    .run();
}

async function deleteTasks() {
  await tasks().delete().run();
}

describe("A sort that only a count follows", () => {
  before(seedTasks);
  afterEach(() => mock.restoreAll());
  after(deleteTasks);

  it("is left out of the query, unlike a sort of every row to count them", () => {
    const counted = {
      "a comparison": ranked().filter(isOpen).count(),
      "a predicate of another shape": ranked().filter(isOpenAfterSort).count(),
      "the rows of a group": tasks().group("state", (rows) =>
        rows.orderBy("rank").filter(isOpen).count(),
      ),
    } satisfies Record<string, Selectable>;
    for (const [name, query] of Object.entries(counted)) {
      assert.deepEqual(filtersAroundSort(query), [true], name);
    }
  });

  it("answers for rows it could not sort, in a group too, unlike a sort that reads a field of a text", async () => {
    const sorted = tasks().orderBy("title.fr");
    await assert.rejects(sorted.run(), /non-object/);
    assert.equal(await sorted.count().run(), TASK_COUNT + 1);
    assert.equal(
      await sorted.filter(isOpen).count().run(),
      await tasks().filter(isOpen).count().run(),
    );
    const counts = await tasks()
      .group("state", (rows) => rows.orderBy("title.fr").count())
      .run();
    assert.equal(
      counts.reduce((total, count) => total + count, 0),
      TASK_COUNT + 1,
    );
  });

  it("still chooses the rows of a page, unlike a sort left out before a slice", async () => {
    const page = tasks().orderBy("state").slice(0, TASK_PAGE_SIZE);
    const isClosed = (task: ValueProxy<Task>) => task.key("state").eq("closed");
    assert.equal(await page.filter(isClosed).count().run(), TASK_PAGE_SIZE);
  });

  it("still orders the ties of a sort whose page is counted, unlike a sort left out unless a slice comes next", async () => {
    const page = tasks()
      .orderBy("rank", "desc")
      .orderBy("state")
      .slice(0, TASK_PAGE_SIZE);
    const isTopRank = (task: ValueProxy<Task>) =>
      task.key("rank").eq(TASK_RANKS - 1);
    assert.equal(await page.filter(isTopRank).count().run(), TASK_PAGE_SIZE);
  });

  it("still counts the null of a field, unlike a sort left out whose count then reads an index that holds none", async () => {
    await tasks().getAll("000").update({ note: null }).run();
    assert.equal(await everyTask().orderBy("rank").count("note").run(), 2);
  });

  it("counts the rows an index across instances lacks, unlike a count of the rows in the index", async () => {
    const sorted = everyTask().orderBy("note");
    assert.equal(await sorted.count().run(), TASK_COUNT + 1);
  });

  it("warns of no missing index across instances, unlike a sort left out after the warning its page logs", async () => {
    const warn = mock.method(Logger, "Warn", () => undefined);
    const sorted = everyTask().orderBy("title");
    assert.equal(await sorted.count().run(), TASK_COUNT + 1);
    assert.equal(warn.mock.callCount(), 0);
    await sorted.slice(0, TASK_PAGE_SIZE).run();
    assert.equal(warn.mock.callCount(), 1);
  });
});

describe("A sort that filters follow", () => {
  before(seedTasks);
  after(deleteTasks);

  it("reads only the rows they keep, and filters its answer again: neither every row nor a bare sort", () => {
    const safe = {
      "a comparison": ranked().filter(isOpen),
      "a default": ranked().filter((task) =>
        task.key("state").default("open").ne("closed"),
      ),
      "a combination": ranked().filter((task) =>
        task.key("rank").gt(1).not().or(isOpen(task)),
      ),
      "a filter another may fail after": ranked()
        .filter(isOpen)
        .filter((task) => task.key("rank").add(1).gt(1)),
      "a sort of a page": tasks()
        .orderBy("state")
        .slice(0, 9)
        .orderBy("rank")
        .filter(isOpen),
    } satisfies Record<string, Selectable>;
    for (const [name, query] of Object.entries(safe)) {
      assert.deepEqual(filtersAroundSort(query), [true, true], name);
    }
  });

  it("reads every row where that could change the answer, unlike a sort that always filters first", () => {
    const renamed = tasks().map((task) => task.merge({ state: "late" }));
    const unsafe = {
      "a predicate of another shape": ranked().filter(isOpenAfterSort),
      "a filter after one that may fail": ranked()
        .filter((task) => task.key("rank").add(1).gt(1))
        .filter(isOpen),
      "a comparison of two fields": ranked().filter((task) =>
        isOpen(task).and(task.key("title").eq(task.key("state"))),
      ),
      "a search for the text of another field": ranked().filter((task) =>
        isOpen(task).and(
          task.key("state").match(task.key("title").cast<string>()),
        ),
      ),
      "a filter after a page": ranked().slice(0, 9).filter(isOpen),
      "mapped rows": renamed.orderBy("rank").filter(isOpen),
      "the rows of a group": tasks().group("state", (rows) =>
        rows.orderBy("rank").filter(isOpen).slice(0, 9),
      ),
      "the left side of a union": ranked()
        .filter(isOpen)
        .union(tasks().orderBy("state")),
      "the right side of a union": tasks()
        .orderBy("state")
        .union(ranked().filter(isOpen)),
      "a write": ranked().filter(isOpen).slice(0, 9).update({ note: "seen" }),
    } satisfies Record<string, Selectable>;
    for (const [name, query] of Object.entries(unsafe)) {
      assert.deepEqual(filtersAroundSort(query), [false, true], name);
    }
  });

  it("answers a page that ends before the row a predicate fails on, unlike a sort that copies every predicate", async () => {
    const titled = ranked().filter((task) =>
      task.key("title").cast<string>().downcase().eq("title"),
    );
    await assert.rejects(titled.run(), /Expected type STRING/);
    const page = await titled.slice(0, TASK_PAGE_SIZE).run();
    assert.equal(page.length, TASK_PAGE_SIZE);
  });

  it("keeps the rows of a page of a union, unlike a side sorted from fewer rows", async () => {
    const isTop = (task: ValueProxy<Task>) =>
      isOpen(task).and(task.key("rank").ge(TASK_RANKS - 1));
    const isTopAfterSort = (task: ValueProxy<Task>) => isTop(task).eq(true);
    const other = tasks().orderBy("state");
    const unions = {
      left: (predicate: Predicate) => ranked().filter(predicate).union(other),
      right: (predicate: Predicate) => other.union(ranked().filter(predicate)),
      both: (predicate: Predicate) =>
        ranked().filter(predicate).union(other.filter(predicate)),
    };
    for (const [side, union] of Object.entries(unions)) {
      assert.deepEqual(
        await union(isTop).slice(0, TASK_PAGE_SIZE).run(),
        await union(isTopAfterSort).slice(0, TASK_PAGE_SIZE).run(),
        side,
      );
    }
  });

  for (const direction of ["asc", "desc"] as const) {
    it(`keeps tied rows in the order of the unfiltered sort, ${direction}, unlike a sort of rows in the order the server stores them`, async () => {
      const sorted = await tasks().orderBy("rank", direction).run();
      assert.deepEqual(
        await tasks().orderBy("rank", direction).filter(isOpen).run(),
        sorted.filter((task) => task.state === "open"),
      );
    });
  }

  it("writes to the rows it did, unlike a write whose filters run before the sort", async () => {
    const ids = await writeToPage(isOpen);
    assert.equal(ids.length, TASK_PAGE_SIZE);
    assert.deepEqual(ids, await writeToPage(isOpenAfterSort));
  });
});

describe("A sort that a text search follows", () => {
  before(seedTasks);
  after(async () => {
    await tasks().delete().run();
  });

  it("runs after the search for a literal text, unlike a sort that only comparisons run before", () => {
    const text = "(?i)a";
    const searches = {
      "a search": (task) => task.key("state").match(text),
      "a negated search": (task) => task.key("state").match(text).not(),
      "a search of three fields": (task) =>
        task
          .key("state")
          .match(text)
          .or(task.key("title").cast<string>().match(text))
          .or(task.key("note").default("").match(text)),
    } satisfies Record<string, Predicate>;
    for (const [name, search] of Object.entries(searches)) {
      const query = ranked().filter(search);
      assert.deepEqual(filtersAroundSort(query, text), [true, true], name);
    }
  });

  it("runs before the search for any other pattern, unlike a sort that every pattern runs before", () => {
    for (const pattern of ["a.b", "(", String.raw`\d`, "x".repeat(1001)]) {
      const query = ranked().filter((task) => task.key("state").match(pattern));
      assert.deepEqual(filtersAroundSort(query, pattern), [false, true]);
    }
  });

  it("answers a page that ends before the row whose number downcase refuses, unlike a sort that every chain ending in a match runs before", async () => {
    const titled = ranked().filter((task) =>
      task.key("title").cast<string>().downcase().match("title"),
    );
    await assert.rejects(titled.run(), /Expected type STRING/);
    const page = await titled.slice(0, TASK_PAGE_SIZE).run();
    assert.equal(page.length, TASK_PAGE_SIZE);
  });

  it("answers the rows whose text matches among numbers, null, lists, binary values and a row without the field, unlike a match without its type guard", async () => {
    const sorted = await ranked().run();
    const isLabelled = (task: ValueProxy<Task>) =>
      task.key("label").cast<string>().match("(?i)a");
    assert.deepEqual(
      await ranked().filter(isLabelled).run(),
      sorted.filter(({ label }) => label === "Ada"),
    );
    assert.deepEqual(
      await ranked()
        .filter((task) => isLabelled(task).not())
        .run(),
      sorted.filter(({ label }) => label !== undefined && label !== "Ada"),
    );
  });
});
