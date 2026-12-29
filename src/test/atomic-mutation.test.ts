import { mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { RethinkDBErrorType } from "rethinkdb-ts";
import { RethinkDBError } from "rethinkdb-ts/lib/error/error";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import { Schema, type AtomicUpdate } from "@antelopejs/interface-database";

import * as connection from "../connection";
import { validateWriteResult } from "../write-result";
import { RunQuery } from "../implementations/database/query";
import type { QueryStage } from "../implementations/database/utils";

type NestedFields = {
  removed?: boolean;
  retained: string;
  stage?: string;
  args?: string[];
  date?: Date;
};

type AtomicRecord = {
  _id: string;
  revision?: string | null;
  value: string;
  nested?: NestedFields;
  tenant_id?: string;
};

type Execute = typeof connection.executeTermJson;

interface AtomicTables {
  records: AtomicRecord;
}

const schema = new Schema<AtomicTables>("test-atomic-mutation", {
  records: { fields: { value: "string", revision: "string" }, indexes: {} },
});
const table = schema.instance("owner").table("records");
const initialRevision = "initial";
const SLOW_TEST_TIMEOUT_MS = 120000;

function update(value: string): AtomicUpdate<AtomicRecord> {
  return {
    type: "update",
    revisionField: "revision",
    expectedRevision: initialRevision,
    nextRevision: `revision-${value}`,
    patch: { value },
  };
}

function targetsSchema(term: TermJson): boolean {
  return JSON.stringify(term).includes(JSON.stringify(schema.id));
}

function mockSchemaExecution(implementation: Execute) {
  const execute = connection.executeTermJson;
  const fault = mock.fn(implementation);
  mock.method(connection, "executeTermJson", (term: TermJson) =>
    targetsSchema(term) ? fault(term) : execute(term),
  );
  return fault;
}

async function insertRecord(): Promise<string> {
  const key = randomUUID();
  await table
    .insert({ _id: key, revision: initialRevision, value: "original" })
    .run();
  return key;
}

describe("Atomic single-record mutations", function () {
  this.timeout(SLOW_TEST_TIMEOUT_MS);
  before(async () => {
    await schema.createInstance("owner").run();
    await schema.createInstance().run();
  });
  afterEach(() => mock.restoreAll());
  after(async () => {
    await schema.destroyInstance("owner").run();
    await schema.destroyInstance().run();
  });
  it("replaces fields literally, including dates", replaceFields);
  it("does not retry lost acknowledgements", lostAcknowledgement);
  it(
    "rejects absent or malformed acknowledgement counts",
    malformedAcknowledgement,
  );
  it("rejects invalid input before sending", rejectInvalid);
  it("distinguishes definite and uncertain errors", classifyErrors);
  it("fails closed on malformed stages", rejectStages);
});

async function replaceFields() {
  const key = await insertRecord();
  await table
    .get(key)
    .update({ nested: { removed: true, retained: "old" } })
    .run();
  const nested = {
    retained: "new",
    stage: "delete",
    args: ["data"],
    date: new Date("2026-01-02T03:04:05Z"),
  };
  const request = { ...update("unused"), patch: { nested } };
  assert.equal(await table.atomicMutation(key, request).run(), "applied");
  const stored = await table.get(key).run();
  assert.deepEqual(stored.nested, nested);
  assert.equal(stored.value, "original");
  assert.equal(stored.revision, request.nextRevision);
}

async function lostAcknowledgement() {
  const key = await insertRecord();
  const execute = connection.executeTermJson;
  const fault = mockSchemaExecution(
    async (...args: Parameters<typeof execute>) => {
      await execute(...args);
      throw new Error("Connection closed before acknowledgement");
    },
  );
  assert.equal(
    await table.atomicMutation(key, update("committed")).run(),
    "unknown",
  );
  assert.equal(fault.mock.callCount(), 1);
  mock.restoreAll();
  assert.equal((await table.get(key).run()).revision, "revision-committed");
}

async function malformedAcknowledgement() {
  const key = await insertRecord();
  const empty = {
    errors: 0,
    inserted: 0,
    deleted: 0,
    replaced: 0,
    unchanged: 0,
    skipped: 0,
  };
  for (const result of [
    undefined,
    empty,
    { ...empty, replaced: 2 },
    { ...empty, unchanged: 1, skipped: 1 },
  ]) {
    const fault = mockSchemaExecution(async () => result);
    assert.equal(
      await table.atomicMutation(key, update("malformed")).run(),
      "unknown",
    );
    assert.equal(fault.mock.callCount(), 1);
    mock.restoreAll();
  }
  assert.equal((await table.get(key).run()).revision, initialRevision);
}

async function rejectInvalid() {
  const key = await insertRecord();
  const fault = mockSchemaExecution(async () => {
    throw new Error("Must not send");
  });
  await assert.rejects(
    table
      .atomicMutation(key, {
        ...update("scope"),
        patch: { tenant_id: "other" },
      })
      .run(),
  );
  assert.equal(fault.mock.callCount(), 0);
}

async function classifyErrors() {
  const key = await insertRecord();
  for (const type of [
    RethinkDBErrorType.CONNECTION,
    RethinkDBErrorType.OP_INDETERMINATE,
  ]) {
    const fault = mockSchemaExecution(async () => {
      throw new RethinkDBError("Uncertain", { type });
    });
    assert.equal(
      await table.atomicMutation(key, update("unknown")).run(),
      "unknown",
    );
    assert.equal(fault.mock.callCount(), 1);
    mock.restoreAll();
  }
  mockSchemaExecution(async (term: TermJson) => {
    validateWriteResult(term, {
      inserted: 0,
      replaced: 0,
      unchanged: 0,
      errors: 1,
      deleted: 0,
      skipped: 0,
      first_error: "Untyped write failure",
    });
  });
  assert.equal(
    await table.atomicMutation(key, update("untyped")).run(),
    "unknown",
  );
  mock.restoreAll();
  const error = new RethinkDBError("Invalid query", {
    type: RethinkDBErrorType.QUERY_LOGIC,
  });
  mockSchemaExecution(async () => {
    throw error;
  });
  await assert.rejects(
    table.atomicMutation(key, update("invalid")).run(),
    error,
  );
}

async function rejectStages() {
  const terminal: QueryStage = {
    stage: "atomicMutation",
    args: [randomUUID(), update("invalid")],
  };
  const prefix: QueryStage[] = [
    { stage: "schema", options: { id: schema.id }, args: [] },
    { stage: "instance", options: { id: "owner" }, args: [] },
    { stage: "table", options: { id: "records" }, args: [] },
  ];
  const fault = mockSchemaExecution(async () => {
    throw new Error("Must not send");
  });
  await assert.rejects(
    RunQuery([...prefix, { stage: "get", args: ["id"] }, terminal]),
  );
  await assert.rejects(
    RunQuery([...prefix, terminal, { stage: "delete", args: [] }]),
  );
  assert.equal(fault.mock.callCount(), 0);
}
