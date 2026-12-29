import { mock } from "node:test";
import assert from "node:assert/strict";
import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import {
  CROSS_INSTANCE,
  Schema,
  type SchemaDefinition,
  type Stream,
} from "@antelopejs/interface-database";

import { Logger } from "../utils/logger";
import { executeTermJson } from "../connection";
import { Schemas } from "../implementations/database/schema";
import { SelectionQuery } from "../implementations/database/selection";
import {
  IsList,
  IsObject,
  IsTextList,
  type QueryStage,
} from "../implementations/database/utils";
import {
  InitializeSchemaDatabase,
  retryWithBackoff,
} from "../implementations/database/initialize";

type IndexValue = string | number | Array<string | number> | undefined;

interface Item {
  [field: string]: IndexValue;
  _id: string;
  status?: string;
  rank?: number;
  tags?: string[] | string;
  category?: string;
}

interface Label {
  _id: string;
  tag: string;
}

interface LookedUpLabel {
  _id: string;
  tag: Item | null;
}

interface Tables {
  items: Item;
  labels: Label;
}

interface Selectable {
  build(): QueryStage[];
}

const SCHEMA_ID = "test-instance-indexes";
const CONCURRENT_SCHEMA_ID = "test-instance-indexes-concurrent";
const CONCURRENT_BOOTS = 4;
const SLOW_TEST_TIMEOUT_MS = 120000;
const TABLE = "items";
const LABELS = "labels";
const DEFINITION: SchemaDefinition = {
  items: {
    fields: { status: "string", rank: "number", tags: ["string"] },
    indexes: {
      status: {},
      status_rank: { fields: ["status", "rank"] },
      tags: { multi: true },
      category: { crossInstance: true },
    },
  },
  labels: { fields: { tag: "string" }, indexes: {} },
};
const DOCUMENTS = {
  alpha: [
    {
      _id: "a1",
      status: "open",
      rank: 1,
      tags: ["red", "red", "blue"],
      category: "x",
    },
    { _id: "a2", status: "open", rank: 2, tags: ["blue"], category: "y" },
    { _id: "a3", status: "closed", rank: 3, tags: "red", category: "x" },
    { _id: "a4", rank: 4 },
  ],
  beta: [
    { _id: "b1", status: "open", rank: 1, tags: ["red"], category: "x" },
    { _id: "b2", status: "closed", rank: 2, category: "y" },
    { _id: "b3", status: "open", tags: ["green"] },
  ],
} satisfies Record<string, Item[]>;
const LABEL_DOCUMENTS: Label[] = ["red", "blue", "green", "white"].map(
  (tag) => ({ _id: tag, tag }),
);

const db: TermJson = [TermType.DB, [SCHEMA_ID]];
const table: TermJson = [TermType.TABLE, [db, TABLE]];
let schema: Schema<Tables>;

function list(...values: TermJson[]): TermJson {
  return [TermType.MAKE_ARRAY, values];
}

function field(name: string): TermJson {
  return [TermType.BRACKET, [[TermType.VAR, [0]], name]];
}

function ids(documents: Item[]): string[] {
  return documents.map((document) => document._id).sort();
}

function sortValues(values: unknown[]): string[] {
  return values.map((value) => JSON.stringify(value)).sort();
}

const isRanked: Parameters<Stream<Item>["filter"]>[0] = (item) =>
  item.key("rank").default(1).ge(1);

function buildTerm(query: Selectable): TermJson {
  return SelectionQuery.decode(
    query.build(),
    SelectionQuery.newContext(),
  ).buildTerm();
}

async function dropDatabase(name: string) {
  const databases: unknown = await executeTermJson([TermType.DB_LIST, []]);
  assert.ok(IsTextList(databases));
  if (databases.includes(name)) {
    await executeTermJson([TermType.DB_DROP, [name]]);
  }
}

async function createLegacyIndexes() {
  await executeTermJson([TermType.DB_CREATE, [SCHEMA_ID]]);
  await executeTermJson([
    TermType.TABLE_CREATE,
    [db, TABLE],
    { primary_key: "_id" },
  ]);
  const compound = [
    TermType.FUNC,
    [list(0), list(field("status"), field("rank"))],
  ];
  await executeTermJson([TermType.INDEX_CREATE, [table, "status"]]);
  await executeTermJson([
    TermType.INDEX_CREATE,
    [table, "status_rank", compound],
  ]);
  await executeTermJson([
    TermType.INDEX_CREATE,
    [table, "tags"],
    { multi: true },
  ]);
  await executeTermJson([TermType.INDEX_CREATE, [table, "tenant_id"]]);
}

describe("Instance-prefixed indexes", function () {
  this.timeout(SLOW_TEST_TIMEOUT_MS);
  before(async () => {
    await dropDatabase(SCHEMA_ID);
    await createLegacyIndexes();
    await Schemas.register(SCHEMA_ID, DEFINITION);
    schema = new Schema<Tables>(SCHEMA_ID, DEFINITION);
    for (const [instanceId, documents] of Object.entries(DOCUMENTS)) {
      await schema.createInstance(instanceId).run();
      await schema.instance(instanceId).table(TABLE).insert(documents).run();
    }
    await schema.instance("alpha").table(LABELS).insert(LABEL_DOCUMENTS).run();
  });
  afterEach(() => mock.restoreAll());
  after(async () => {
    await dropDatabase(SCHEMA_ID);
    await dropDatabase(CONCURRENT_SCHEMA_ID);
  });
  it(
    "adds instance-prefixed indexes to a table with legacy indexes",
    upgradeLegacyTable,
  );
  it("keeps scoped getAll results", scopedGetAllResults);
  it("keeps scoped multi-index getAll results", scopedMultiGetAll);
  it("keeps scoped between results", scopedBetween);
  it("keeps scoped orderBy unindexed", scopedOrderBy);
  it("uses the unprefixed index for crossInstance indexes", crossInstanceIndex);
  it(
    "keeps the index of a cross-instance sort that a filter follows, and the documents missing the field",
    crossInstanceFilteredSort,
  );
  it(
    "warns once per index for unindexed cross-instance reads",
    crossInstanceWarning,
  );
  it(
    "scans other indexes across instances with the same results",
    crossInstanceScan,
  );
  it(
    "keeps cross-instance count and distinct results on other indexes",
    crossInstanceDistinct,
  );
  it(
    "looks up multi indexes across instances without an index",
    crossInstanceLookup,
  );
  it(
    "creates the database and indexes from concurrent boots",
    concurrentInitialization,
  );
  it("retries schema initialization with a bound", boundedRetry);
});

async function upgradeLegacyTable() {
  const indexes: unknown = await executeTermJson([
    TermType.INDEX_LIST,
    [table],
  ]);
  assert.ok(IsTextList(indexes));
  assert.deepEqual(indexes.sort(), [
    "category",
    "category__i",
    "status",
    "status__i",
    "status_rank",
    "status_rank__i",
    "tags",
    "tags__i",
    "tenant_id",
  ]);
  const statuses: unknown = await executeTermJson([
    TermType.INDEX_STATUS,
    [table],
  ]);
  assert.ok(IsList(statuses));
  assert.ok(
    statuses.every(
      (status) => IsObject(status) && "ready" in status && status.ready,
    ),
  );
}

async function scopedGetAllResults() {
  const expected = {
    alpha: { status: ["a1", "a2", "a3"], rank: ["a2"] },
    beta: { status: ["b1", "b2", "b3"], rank: [] },
  };
  for (const [tenantId, want] of Object.entries(expected)) {
    const items = schema.instance(tenantId).table(TABLE);
    assert.deepEqual(
      ids(await items.getAll(["open", "closed"], "status").run()),
      want.status,
    );
    assert.deepEqual(
      ids(await items.getAll([["open", 2]], "status_rank").run()),
      want.rank,
    );
  }
}

async function scopedMultiGetAll() {
  const items = schema.instance("alpha").table(TABLE);
  for (const [keys, expected] of [
    [["red"], ["a1", "a3"]],
    [["blue"], ["a1", "a2"]],
    [
      ["red", "blue"],
      ["a1", "a2", "a3"],
    ],
  ]) {
    assert.deepEqual(ids(await items.getAll(keys, "tags").run()), expected);
  }
}

async function scopedBetween() {
  const items = schema.instance("alpha").table(TABLE);
  assert.deepEqual(ids(await items.between("status", "closed", "open").run()), [
    "a3",
  ]);
  assert.deepEqual(
    ids(await items.between("status_rank", ["open", 1], ["open", 2]).run()),
    ["a1"],
  );
  assert.deepEqual(ids(await items.between("tags", "a", "s").run()), [
    "a1",
    "a2",
    "a3",
  ]);
}

async function scopedOrderBy() {
  const items = schema.instance("alpha").table(TABLE);
  const ordered: Item[] = await items.orderBy("status").run();
  assert.deepEqual(
    ordered.slice(0, 2).map((item) => item._id),
    ["a4", "a3"],
  );
  assert.deepEqual(ids(ordered.slice(2)), ["a1", "a2"]);
}

async function crossInstanceIndex() {
  const items = schema.instance(CROSS_INSTANCE).table(TABLE);
  const warn = mock.method(Logger, "Warn", () => undefined);
  assert.deepEqual(ids(await items.getAll("x", "category").run()), [
    "a1",
    "a3",
    "b1",
  ]);
  assert.deepEqual(ids(await items.between("category", "x", "z").run()), [
    "a1",
    "a2",
    "a3",
    "b1",
    "b2",
  ]);
  assert.equal(warn.mock.callCount(), 0);
}

async function crossInstanceFilteredSort() {
  const items = schema.instance(CROSS_INSTANCE).table(TABLE);
  const query = items.orderBy("category").filter(isRanked);
  const byIndex = [TermType.ORDER_BY, [table], { index: "category" }];
  assert.ok(
    JSON.stringify(buildTerm(query)).includes(JSON.stringify(byIndex)),
    "the sort reads no index",
  );
  const sorted: Item[] = await query.run();
  assert.deepEqual(
    sorted.map((item) => item._id),
    ["a4", "b3", "a1", "a3", "b1", "a2", "b2"],
  );
}

async function crossInstanceScan() {
  mock.method(Logger, "Warn", () => undefined);
  const items = schema.instance(CROSS_INSTANCE).table(TABLE);
  assert.deepEqual(
    ids(await items.getAll(["open", "closed"], "status").run()),
    ["a1", "a2", "a3", "b1", "b2", "b3"],
  );
  assert.deepEqual(
    ids(await items.getAll([["open", 1]], "status_rank").run()),
    ["a1", "b1"],
  );
  assert.deepEqual(ids(await items.between("status", "closed", "open").run()), [
    "a3",
    "b2",
  ]);
  assert.deepEqual(ids(await items.getAll("blue", "tags").run()), ["a1", "a2"]);
  assert.deepEqual(ids(await items.getAll("red", "tags").run()), [
    "a1",
    "a3",
    "b1",
  ]);
  const ordered: Item[] = await items.orderBy("status").run();
  assert.deepEqual(
    ordered.map((item) => item.status),
    [undefined, "closed", "closed", "open", "open", "open", "open"],
  );
}

async function crossInstanceDistinct() {
  mock.method(Logger, "Warn", () => undefined);
  const items = schema.instance(CROSS_INSTANCE).table(TABLE);
  for (const index of ["status", "status_rank", "tags"] as const) {
    const legacy: TermJson = [TermType.DISTINCT, [table], { index }];
    const distinct = sortValues(await items.distinct(index).run());
    const legacyValues: unknown = await executeTermJson(legacy);
    assert.ok(IsList(legacyValues));
    assert.deepEqual(distinct, sortValues(legacyValues));
    assert.equal(
      await items.count(index).run(),
      await executeTermJson([TermType.COUNT, [legacy]]),
    );
  }
}

async function crossInstanceLookup() {
  mock.method(Logger, "Warn", () => undefined);
  const items = schema.instance(CROSS_INSTANCE).table(TABLE);
  const labels = schema.instance(CROSS_INSTANCE).table(LABELS);
  const holders = new Map<string, string[]>([
    ["red", ["a1", "a3", "b1"]],
    ["blue", ["a1", "a2"]],
    ["green", ["b3"]],
    ["white", []],
  ]);
  const found: LookedUpLabel[] = await labels
    .lookup(items, "tag", "tags")
    .run();
  assert.equal(found.length, LABEL_DOCUMENTS.length);
  for (const label of found) {
    const expected = holders.get(label._id) ?? [];
    assert.equal(label.tag === null, expected.length === 0);
    assert.ok(label.tag === null || expected.includes(label.tag._id));
  }
  assert.ok(found.some((label) => label._id === "blue" && label.tag !== null));
}

async function crossInstanceWarning() {
  const warn = mock.method(Logger, "Warn", () => undefined);
  const items = schema.instance(CROSS_INSTANCE).table(TABLE);
  const labels = schema.instance(CROSS_INSTANCE).table(LABELS);
  buildTerm(labels.lookup(items.pluck("status"), "tag", "status"));
  assert.equal(warn.mock.callCount(), 0);
  buildTerm(labels.lookup(items, "tag", "tags"));
  buildTerm(items.count("tags"));
  buildTerm(items.distinct("tags"));
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0].arguments[0]), /index 'tags'/);
  buildTerm(items.getAll("open", "status"));
  buildTerm(items.between("status", "a", "z"));
  buildTerm(items.orderBy("status"));
  buildTerm(items.filter((item) => item.key("status").eq("open")));
  assert.equal(warn.mock.callCount(), 2);
  assert.match(String(warn.mock.calls[1].arguments[0]), /index 'status'/);
  buildTerm(items.orderBy("status_rank").filter(isRanked));
  buildTerm(items.distinct("category"));
  assert.equal(warn.mock.callCount(), 3);
}

function runConcurrently<T>(boot: () => Promise<T>) {
  return Promise.all(Array.from({ length: CONCURRENT_BOOTS }, boot));
}

async function concurrentInitialization() {
  await dropDatabase(CONCURRENT_SCHEMA_ID);
  const tablesOnly: SchemaDefinition = Object.fromEntries(
    Object.entries(DEFINITION).map(([name, definition]) => [
      name,
      { ...definition, indexes: {} },
    ]),
  );
  await InitializeSchemaDatabase(CONCURRENT_SCHEMA_ID, tablesOnly);
  await runConcurrently(() =>
    InitializeSchemaDatabase(CONCURRENT_SCHEMA_ID, DEFINITION),
  );
  const concurrentTable: TermJson = [
    TermType.TABLE,
    [[TermType.DB, [CONCURRENT_SCHEMA_ID]], TABLE],
  ];
  const indexes: unknown = await executeTermJson([
    TermType.INDEX_LIST,
    [concurrentTable],
  ]);
  assert.ok(IsTextList(indexes));
  assert.deepEqual(indexes.sort(), [
    "category",
    "category__i",
    "status__i",
    "status_rank__i",
    "tags__i",
    "tenant_id",
  ]);
}

async function boundedRetry() {
  let calls = 0;
  const flaky = async () => {
    calls += 1;
    if (calls === 1) {
      throw new Error("transient");
    }
    return calls;
  };
  mock.method(Logger, "Warn", () => undefined);
  assert.equal(await retryWithBackoff(flaky), 2);
  let failures = 0;
  const broken = async () => {
    failures += 1;
    throw new Error("permanent");
  };
  await assert.rejects(retryWithBackoff(broken, 2), /permanent/);
  assert.equal(failures, 2);
}
