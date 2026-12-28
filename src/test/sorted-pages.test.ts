import { mock } from "node:test";
import assert from "node:assert/strict";
import { TermType } from "rethinkdb-ts/lib/proto/enums";
import {
  CROSS_INSTANCE,
  Schema,
  type Stream,
  type ValueProxy,
} from "@antelopejs/interface-database";

import { Logger } from "../utils/logger";
import { SelectionQuery } from "../implementations/database/selection";
import type { QueryStage } from "../implementations/database/utils";

interface Ticket {
  _id: string;
  status: string;
  queue: string;
  note: string;
  rank?: number | null;
  agent?: string;
}

interface Agent {
  _id: string;
  queue: string;
}

type Direction = "asc" | "desc";

const SCHEMA_ID = "test-sorted-pages";
const TABLE = "tickets";
const AGENTS = "agents";
const INSTANCES = ["north", "south"];
const STATUSES = ["closed", "open", "open", "open", "open"];
const QUEUES = ["billing", "sales", "support"];
const TICKETS_PER_INSTANCE = 600;
const AGENT_QUEUES = ["billing", "billing", "sales", "sales"];
const PAGE_SIZE = 50;
const NOTE_LENGTH = 2000;
/** More rows than a page may read through an index, so the last pages are sorted in memory. */
const RANKED_TICKETS = 1200;
const RANKS: Array<(position: number) => Pick<Ticket, "rank">> = [
  () => ({}),
  () => ({ rank: null }),
  () => ({ rank: 1 }),
  (position) => ({ rank: position }),
];
const RANKINGS = {
  "that lack the field": RANKS[0],
  "that hold null": RANKS[1],
  "that share a number": RANKS[2],
  "of every kind": (position) => RANKS[position % RANKS.length](position),
} satisfies Record<string, (position: number) => Pick<Ticket, "rank">>;
/** Multiplies a position into an `_id` order unlike the order of insertion. */
const SHUFFLE = 7;
const SUITE_TIMEOUT_MS = 120_000;

const schema = new Schema<{ [TABLE]: Ticket; [AGENTS]: Agent }>(SCHEMA_ID, {
  [TABLE]: {
    fields: {
      status: "string",
      queue: "string",
      note: "string",
      rank: "number",
    },
    indexes: { status: {}, rank: {} },
  },
  [AGENTS]: { fields: { queue: "string" }, indexes: {} },
});

function tickets(instanceId: Parameters<typeof schema.instance>[0]) {
  return schema.instance(instanceId).table(TABLE);
}

function agents() {
  return schema.instance("north").table(AGENTS);
}

const READS = {
  "one instance": () => tickets("north"),
  "a cross-instance read": () => tickets(CROSS_INSTANCE),
  "a cross-instance read by an index it scans": () =>
    tickets(CROSS_INSTANCE).getAll("open", "status"),
  "one key of an index": () => tickets("north").getAll("open", "status"),
  "several keys of an index": () =>
    tickets("north").getAll(["open", "closed"], "status"),
  "a range of an index": () => tickets("north").between("status", "a", "z"),
  "a filter and a map": () =>
    tickets("north")
      .filter((ticket) => ticket.key("status").eq("open"))
      .map((ticket) => ticket.merge({ status: "listed" })),
  "a union": () => tickets("north").union(tickets("south")),
  "a filtered union of an index key and a union": () =>
    tickets("north")
      .getAll("open", "status")
      .union(
        tickets("south").union(tickets("north").getAll("closed", "status")),
      )
      .filter((ticket) => ticket.key("queue").ne("support")),
  "a join": () =>
    tickets("north")
      .join(
        agents(),
        (ticket, agent) => ticket.key("queue").eq(agent.key("queue")),
        (ticket, agent) =>
          ticket.merge({ agent: agent.key("_id").default("") }),
      )
      .cast<Ticket>(),
  "an inner join of a few rows with many": () =>
    agents()
      .joinInner(
        tickets("north"),
        (agent, ticket) => ticket.key("queue").ne(agent.key("queue")),
        (agent, ticket) => ticket.merge({ agent: agent.key("_id") }),
      )
      .cast<Ticket>(),
} satisfies Record<string, () => Stream<Ticket>>;

function listedKey({ _id, agent }: Ticket): string {
  return `${_id} ${agent}`;
}

async function seedTickets() {
  await tickets(CROSS_INSTANCE).delete().run();
  for (const instanceId of INSTANCES) {
    await tickets(instanceId)
      .insert(
        Array.from({ length: TICKETS_PER_INSTANCE }, (_, position) => ({
          status: STATUSES[position % STATUSES.length],
          queue: QUEUES[position % QUEUES.length],
          note: "x".repeat(NOTE_LENGTH),
        })),
      )
      .run();
  }
}

/** Replaces the tickets of one instance by ranked ones, and answers them in ascending order: no rank, null, then each rank, ties by `_id`. */
async function seedRankedTickets(
  rankOf: (position: number) => Pick<Ticket, "rank">,
): Promise<Ticket[]> {
  const ranked = Array.from({ length: RANKED_TICKETS }, (_, position) => ({
    _id: String((position * SHUFFLE) % RANKED_TICKETS).padStart(4, "0"),
    status: "open",
    queue: "sales",
    note: "x".repeat(NOTE_LENGTH),
    ...rankOf(position),
  }));
  await tickets("north").delete().run();
  await tickets("north").insert(ranked).run();
  const place = ({ rank }: Pick<Ticket, "rank">) =>
    rank === undefined ? -2 : (rank ?? -1);
  return ranked.sort(
    (left, right) =>
      place(left) - place(right) || Number(left._id) - Number(right._id),
  );
}

async function listEveryPageWhileRowsGrow(
  read: () => Stream<Ticket>,
  direction: Direction,
  total: number,
  field: "queue" | "rank" = "queue",
): Promise<Ticket[]> {
  const listed: Ticket[] = [];
  for (let offset = 0; offset < total; offset += PAGE_SIZE) {
    const page = await read()
      .orderBy(field, direction)
      .slice(offset, PAGE_SIZE)
      .run();
    listed.push(...page);
    await tickets(CROSS_INSTANCE)
      .getAll(page.map((ticket) => ticket._id))
      .update({ note: "x".repeat(3 * NOTE_LENGTH) })
      .run();
  }
  return listed;
}

describe("Pages of rows that share the sorted value", function () {
  this.timeout(SUITE_TIMEOUT_MS);
  before(async () => {
    for (const instanceId of INSTANCES) {
      await schema.createInstance(instanceId).run();
    }
    await agents().delete().run();
    await agents()
      .insert(AGENT_QUEUES.map((queue) => ({ queue })))
      .run();
  });
  beforeEach(async () => {
    mock.method(Logger, "Warn", () => undefined);
    await seedTickets();
  });
  afterEach(() => mock.restoreAll());
  after(async () => {
    await tickets(CROSS_INSTANCE).delete().run();
    await agents().delete().run();
    for (const instanceId of INSTANCES) {
      await schema.destroyInstance(instanceId).run();
    }
  });

  for (const [name, read] of Object.entries(READS)) {
    for (const direction of ["asc", "desc"] as const) {
      it(`hold each row of ${name} once, sorted ${direction}, when a write lands between two pages`, async () => {
        const expected = (await read().run()).map(listedKey);
        const listed = await listEveryPageWhileRowsGrow(
          read,
          direction,
          expected.length,
        );

        const distinct = new Set(listed.map(listedKey));
        assert.equal(
          distinct.size,
          expected.length,
          `${distinct.size} distinct rows listed of ${expected.length}`,
        );
        const queues = listed.map((ticket) => ticket.queue);
        const sorted = [...queues].sort();
        assert.deepEqual(
          queues,
          direction === "asc" ? sorted : sorted.reverse(),
        );
      });
    }
  }

  for (const [name, rankOf] of Object.entries(RANKINGS)) {
    for (const direction of ["asc", "desc"] as const) {
      it(`keep one order past the last page the index answers, for rows ${name} sorted ${direction}`, async () => {
        const ascending = await seedRankedTickets(rankOf);
        const listed = await listEveryPageWhileRowsGrow(
          () => tickets("north"),
          direction,
          RANKED_TICKETS,
          "rank",
        );
        const expected =
          direction === "asc" ? ascending : [...ascending].reverse();
        assert.deepEqual(
          listed.map((ticket) => ticket._id),
          expected.map((ticket) => ticket._id),
        );
      });
    }
  }

  it("still take a write when several keys of an index select the sorted rows", async () => {
    const updated = await tickets("north")
      .getAll(["open", "closed"], "status")
      .orderBy("queue")
      .slice(0, PAGE_SIZE)
      .update({ note: "seen" })
      .run();
    assert.equal(updated, PAGE_SIZE);
  });
});

interface Task {
  _id: string;
  rank: number;
  state: string;
  title: string | number;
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
    fields: { rank: "number", state: "string", title: "string" },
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

/** Whether the rows the sort by rank reads, and the rows it answers, go through a filter by state. */
function filtersAroundSort(query: Selectable): boolean[] {
  const context = SelectionQuery.newContext();
  const term = SelectionQuery.buildTermJson(query.build(), context);
  return JSON.stringify(term)
    .split(JSON.stringify([TermType.ASC, ["rank"]]))
    .map((side) => side.includes('"open"'));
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
