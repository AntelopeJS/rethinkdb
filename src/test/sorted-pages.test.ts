import { mock } from "node:test";
import assert from "node:assert/strict";
import {
  CROSS_INSTANCE,
  Schema,
  type Stream,
} from "@antelopejs/interface-database";

import { Logger } from "../utils/logger";

interface Ticket {
  _id: string;
  status: string;
  queue: string;
  note: string;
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
const SUITE_TIMEOUT_MS = 120_000;

const schema = new Schema<{ [TABLE]: Ticket; [AGENTS]: Agent }>(SCHEMA_ID, {
  [TABLE]: {
    fields: { status: "string", queue: "string", note: "string" },
    indexes: { status: {} },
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

async function listEveryPageWhileRowsGrow(
  read: () => Stream<Ticket>,
  direction: Direction,
  total: number,
): Promise<Ticket[]> {
  const listed: Ticket[] = [];
  for (let offset = 0; offset < total; offset += PAGE_SIZE) {
    const page = await read()
      .orderBy("queue", direction)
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
