import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

interface Job {
  _id: string;
  state: string;
  ticket: string;
  by?: number;
  expires: number;
}

interface Owner {
  _id: string;
  until: number;
}

const schema = new Schema<{ jobs: Job; owners: Owner }>("test-racing-writes", {
  jobs: {
    fields: { state: "string", ticket: "string", expires: "number" },
    indexes: { ticket: {} },
  },
  owners: { fields: { until: "number" }, indexes: {} },
});
const jobs = schema.instance("racing").table("jobs");
const owners = schema.instance("racing").table("owners");

const JOB_COUNT = 20;
const WORKER_COUNT = 10;
const ROW_COUNT = 1000;
const PAST = 1;
const FUTURE = 2;
const NOW = 1.5;

function Ids(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `job-${index}`);
}

async function SeedJobs(ids: string[], expires = FUTURE) {
  await jobs.delete().run();
  await jobs
    .insert(
      ids.map((_id) => ({
        _id,
        state: "todo",
        ticket: `todo:${_id}`,
        expires,
      })),
    )
    .run();
}

/** The jobs more than one of `WORKER_COUNT` workers were told they claimed by `claim`. */
async function DoubleClaims(
  claim: (id: string, worker: number) => Promise<number>,
): Promise<string[]> {
  const ids = Ids(JOB_COUNT);
  await SeedJobs(ids);
  const claimed = await Promise.all(
    ids.map(async (id) => {
      const workers = Array.from({ length: WORKER_COUNT }, (_, worker) =>
        claim(id, worker),
      );
      const counts = await Promise.all(workers);
      return { id, winners: counts.filter((count) => count === 1).length };
    }),
  );
  return claimed.filter(({ winners }) => winners !== 1).map(({ id }) => id);
}

describe("Writes on a selection that race with other writes", () => {
  before(async () => {
    await schema.createInstance("racing").run();
  });

  after(async () => {
    await schema.destroyInstance("racing").run();
  });

  it("claims each job once when workers update by a filter", async () => {
    const doubles = await DoubleClaims((id, by) =>
      jobs
        .filter((job) => job.key("_id").eq(id).and(job.key("state").eq("todo")))
        .update({ state: "taken", by })
        .run(),
    );
    assert.deepEqual(doubles, []);
  });

  it("claims each job once when workers update by the keys of an index", async () => {
    const doubles = await DoubleClaims((id, by) =>
      jobs
        .getAll(`todo:${id}`, "ticket")
        .update({ ticket: `taken:${id}`, by })
        .run(),
    );
    assert.deepEqual(doubles, []);
  });

  it("claims each job once when workers replace by a filter", async () => {
    const doubles = await DoubleClaims((id, by) =>
      jobs
        .filter((job) => job.key("_id").eq(id).and(job.key("state").eq("todo")))
        .replace({
          _id: id,
          state: "taken",
          ticket: `taken:${id}`,
          by,
          expires: FUTURE,
        })
        .run(),
    );
    assert.deepEqual(doubles, []);
  });

  it("keeps a row renewed while a filtered delete runs", async () => {
    const ids = Ids(ROW_COUNT);
    await SeedJobs(ids, PAST);
    const [, renewals] = await Promise.all([
      jobs
        .filter((job) => job.key("expires").lt(NOW))
        .delete()
        .run(),
      Promise.all(
        ids.reverse().map(async (id) => ({
          id,
          renewed: await jobs.get(id).update({ expires: FUTURE }).run(),
        })),
      ),
    ]);
    const kept = new Set(
      (await jobs.run()).map(({ _id }: Pick<Job, "_id">) => _id),
    );
    const lost = renewals
      .filter(({ id, renewed }) => renewed === 1 && !kept.has(id))
      .map(({ id }) => id);
    assert.equal(lost.length, 0);
  });

  it("writes by a filter that reads another table", async () => {
    const ids = Ids(2);
    await SeedJobs(ids);
    await owners.delete().run();
    await owners.insert({ _id: "owner", until: FUTURE + 1 }).run();
    const changed = await jobs
      .filter((job) => job.key("expires").lt(owners.get("owner").key("until")))
      .update({ state: "taken" })
      .run();
    assert.equal(changed, ids.length);
    assert.equal(
      await jobs
        .filter((job) =>
          job.key("expires").lt(owners.get("owner").key("until")),
        )
        .delete()
        .run(),
      ids.length,
    );
  });
});
