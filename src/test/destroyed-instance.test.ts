import { execFile } from "node:child_process";
import path from "node:path";
import { mock } from "node:test";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { r } from "rethinkdb-ts";
import { MasterConnectionPool } from "rethinkdb-ts/lib/connection/master-pool";
import type { Query } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";
import { RunQuery } from "@antelopejs/interface-rethinkdb";

interface NoteRecord {
  _id: string;
  title: string;
  revision: string;
}

type Queue = MasterConnectionPool["queue"];
interface QueryQueue {
  queue: (
    this: MasterConnectionPool,
    ...query: Parameters<Queue>
  ) => ReturnType<Queue>;
}

const SCHEMA_ID = "test-destroyed-instance";
const INSTANCE_ID = "shared";
const REFUSAL = {
  message: `Instance '${INSTANCE_ID}' of schema '${SCHEMA_ID}' does not exist; call createInstance first`,
};
const NOTE: NoteRecord = { _id: "n1", title: "draft", revision: "1" };

const schema = new Schema<{ notes: NoteRecord }>(SCHEMA_ID, {
  notes: { fields: { title: "string", revision: "string" }, indexes: {} },
});
const notes = schema.instance(INSTANCE_ID).table("notes");
const seeds = schema.instance().table("notes");
const storedNotes = r.db(SCHEMA_ID).table("notes");

const WRITES: [string, () => Query<unknown>, unknown][] = [
  ["an insert", () => notes.insert({ ...NOTE, _id: "n2" }), ["n2"]],
  [
    "an insert of the documents of a query",
    () => notes.insert(seeds.map((seed) => seed.merge({ _id: "copy" }))),
    ["copy"],
  ],
  [
    "an insert onto a stored key",
    () => notes.insert({ ...NOTE, title: "kept" }, { conflict: "update" }),
    ["n1"],
  ],
  ["an update", () => notes.get("n1").update({ title: "edited" }), 1],
  [
    "a replace",
    () => notes.get("n1").replace({ title: "new", revision: "2" }),
    1,
  ],
  [
    "an atomic mutation",
    () =>
      notes.atomicMutation("n1", {
        type: "update",
        patch: { title: "atomic" },
        revisionField: "revision",
        expectedRevision: "1",
        nextRevision: "2",
      }),
    "applied",
  ],
  ["a delete", () => notes.delete(), 1],
];

/** Destroys the instance from a second Node process, with a connection and a memory of its own. */
async function destroyFromAnotherProcess() {
  const script = path.join(__dirname, "destroy-instance.js");
  await promisify(execFile)(process.execPath, [script, SCHEMA_ID, INSTANCE_ID]);
}

function beforeNthRequestOn(
  tableName: string,
  nth: number,
  act: () => Promise<void>,
) {
  const pool: QueryQueue = MasterConnectionPool.prototype;
  const { queue } = pool;
  let count = 0;
  mock.method(
    pool,
    "queue",
    async function (
      this: MasterConnectionPool,
      ...[term, options]: Parameters<Queue>
    ) {
      if (JSON.stringify(term).includes(`"${tableName}"`) && ++count === nth) {
        await act();
      }
      return queue.call(this, term, options);
    },
  );
}

describe("An instance this process used and another process destroyed", () => {
  beforeEach(async () => {
    await schema.createInstance(INSTANCE_ID).run();
    await RunQuery(storedNotes.delete());
    await seeds.insert({ ...NOTE, _id: "seed" }).run();
    await notes.insert(NOTE).run();
  });

  afterEach(() => mock.restoreAll());

  after(async () => {
    await schema.destroyInstance(INSTANCE_ID).run();
    await RunQuery(storedNotes.delete());
  });

  for (const [name, write] of WRITES) {
    it(`refuses ${name} and stores nothing`, async () => {
      await destroyFromAnotherProcess();
      await assert.rejects(write().run(), REFUSAL);
      const keys: unknown = await RunQuery(
        storedNotes("_id").coerceTo("array"),
      );
      assert.deepEqual(keys, ["seed"]);
    });
  }

  it("refuses its reads too once a write was refused", async () => {
    await destroyFromAnotherProcess();
    await assert.rejects(notes.insert(NOTE).run(), REFUSAL);
    await assert.rejects(notes.run(), REFUSAL);
  });

  it("accepts writes again once it is created again", async () => {
    await destroyFromAnotherProcess();
    await assert.rejects(notes.insert(NOTE).run(), REFUSAL);
    await schema.createInstance(INSTANCE_ID).run();
    assert.deepEqual(await notes.insert(NOTE).run(), [NOTE._id]);
  });

  it("keeps no row that another process writes while it is destroyed", async () => {
    const late = { ...NOTE, _id: "late", tenant_id: INSTANCE_ID };
    beforeNthRequestOn("__instances__", 1, async () => {
      await RunQuery(storedNotes.insert(late));
    });
    await schema.destroyInstance(INSTANCE_ID).run();
    const keys: unknown = await RunQuery(storedNotes("_id").coerceTo("array"));
    assert.deepEqual(keys, ["seed"]);
  });

  it("keeps the rows of an instance created again before the last delete", async () => {
    beforeNthRequestOn("notes", 2, async () => {
      await schema.createInstance(INSTANCE_ID).run();
      await notes.insert({ ...NOTE, _id: "new" }).run();
    });
    await schema.destroyInstance(INSTANCE_ID).run();
    const kept = await notes.run();
    assert.deepEqual(
      kept.map(({ _id }) => _id),
      ["new"],
    );
  });

  for (const [name, write, answer] of WRITES) {
    it(`sends one request for ${name} while the instance exists`, async () => {
      const queue = mock.method(MasterConnectionPool.prototype, "queue");
      assert.deepEqual(await write().run(), answer);
      assert.equal(queue.mock.callCount(), 1);
    });
  }
});
