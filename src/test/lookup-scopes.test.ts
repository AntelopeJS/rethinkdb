import assert from "node:assert/strict";
import { CROSS_INSTANCE, type Stream } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

import { IsObject } from "../implementations/database/utils";

const SCHEMA_ID = "lookup-scopes";
const INSTANCE = "only";

interface Product {
  _id: string;
  name: string;
  sku?: string | string[] | null;
  tags?: string | Array<string | null>;
  meta: { code: string };
  byName?: never;
  byCode?: never;
  "meta.code"?: never;
  pair?: never;
  labels?: never;
  either?: never;
}

type Key = string | null | Key[];

interface Bundle {
  _id: string;
  key?: Key;
}

const INDEXES = {
  sku: {},
  byName: { fields: ["name"] },
  "meta.code": {},
  byCode: { fields: ["meta.code"] },
  pair: { fields: ["sku", "name"] },
  tags: { multi: true },
  labels: { fields: ["tags"], multi: true },
  either: { fields: ["sku", "tags"], multi: true },
};

const FIELDS = {
  name: "string",
  sku: "string",
  tags: "string[]",
  meta: { code: "string" },
} as const;

const schema = new Schema<{
  scanned: Product;
  indexed: Product;
  shadowed: Product;
  bundles: Bundle;
}>(SCHEMA_ID, {
  scanned: { fields: FIELDS, indexes: INDEXES },
  indexed: {
    fields: FIELDS,
    indexes: Object.fromEntries(
      Object.entries(INDEXES).map(([name, definition]) => [
        name,
        { ...definition, crossInstance: true },
      ]),
    ),
  },
  shadowed: { fields: FIELDS, indexes: { _id: { fields: ["name"] } } },
  bundles: { fields: { key: "string" }, indexes: {} },
});

const PRODUCTS: Product[] = [
  {
    _id: "p1",
    name: "Atlas",
    sku: "s1",
    tags: ["red", "blue"],
    meta: { code: "c1" },
  },
  {
    _id: "p2",
    name: "Brace",
    sku: "s2",
    tags: ["red", "red"],
    meta: { code: "c2" },
  },
  { _id: "p3", name: "Cable", sku: "s1", tags: "blue", meta: { code: "c1" } },
  {
    _id: "p4",
    name: "Atlas",
    sku: null,
    tags: ["green", null],
    meta: { code: "c3" },
  },
  { _id: "p5", name: "s2", meta: { code: "c4" } },
  { _id: "p6", name: "s2", sku: "s2", tags: [], meta: { code: "c5" } },
  {
    _id: "p7",
    name: "Drill",
    sku: ["x", "y"],
    tags: ["x", "y"],
    meta: { code: "c6" },
  },
];

type Case = [
  otherKey: "_id" | keyof typeof INDEXES,
  key: Key | undefined,
  ids: string[],
];

const CASES = new Map<string, Case[]>([
  [
    "the primary key",
    [
      ["_id", "p2", ["p2"]],
      ["_id", ["p3", "p1", "p3"], ["p1", "p3"]],
      ["_id", ["p1", null], ["p1"]],
      ["_id", ["é", "p1"], ["p1"]],
    ],
  ],
  [
    "an index on the field it is named after",
    [
      ["sku", "s2", ["p2", "p6"]],
      ["sku", ["s1", "s2", "s1"], ["p1", "p2", "p3", "p6"]],
      ["sku", ["s1", null], ["p1", "p3", "p4"]],
      ["sku", undefined, []],
    ],
  ],
  [
    "an index on one field of another name",
    [
      ["byName", "Cable", ["p3"]],
      ["byName", ["Atlas", "Cable", "Atlas"], ["p1", "p3", "p4"]],
      ["byName", "s1", []],
    ],
  ],
  [
    "an index on a nested field",
    [
      ["meta.code", "c1", ["p1", "p3"]],
      ["byCode", "c2", ["p2"]],
      ["byCode", ["c1", "c2", "c1"], ["p1", "p2", "p3"]],
    ],
  ],
  [
    "a compound index",
    [
      ["pair", ["s1", "Atlas"], ["p1"]],
      ["pair", ["Atlas", "s1"], []],
      ["pair", ["s1"], []],
      ["pair", ["s1", "Atlas", "p1"], []],
      ["pair", [null, "Atlas"], ["p4"]],
      ["pair", [["s1", "Atlas"]], []],
      ["pair", "s1", []],
      ["pair", undefined, []],
      ["pair", [], []],
    ],
  ],
  [
    "a multi index",
    [
      ["tags", "red", ["p1", "p2"]],
      ["tags", "blue", ["p1", "p3"]],
      ["tags", ["red", "blue"], ["p1", "p2", "p3"]],
      ["tags", ["green", null], ["p4"]],
      ["tags", [], []],
      ["labels", "blue", ["p1", "p3"]],
      ["labels", ["blue", "red", "blue"], ["p1", "p2", "p3"]],
    ],
  ],
  [
    "a multi index of several fields",
    [
      ["either", "blue", ["p3"]],
      ["either", ["red", "blue"], ["p1"]],
      ["either", ["x", "y"], ["p7"]],
      ["either", "s2", ["p2", "p6"]],
      ["either", ["s1", "s2"], []],
    ],
  ],
]);

function BundleId(otherKey: string, key: Key | undefined): string {
  return `${otherKey} ${key === undefined ? "missing" : JSON.stringify(key)}`;
}

const SCOPES = { scoped: INSTANCE, cross: CROSS_INSTANCE } as const;
const TABLES = ["scanned", "indexed"] as const;
const PLUCKED_TABLES = [...TABLES, "shadowed"] as const;
/** Only a read across instances takes another path on an index declared `crossInstance`. */
const READS = [
  ["scoped", "scanned"],
  ["cross", "scanned"],
  ["cross", "indexed"],
] as const;
const PLUCKED_READS = [
  ...READS,
  ["scoped", "shadowed"],
  ["cross", "shadowed"],
] as const;

async function LookedUpIds(
  scope: keyof typeof SCOPES,
  table: (typeof TABLES)[number],
  otherKey: Case[0],
  bundleId: string,
): Promise<string[]> {
  const bundle = await schema
    .instance(INSTANCE)
    .table("bundles")
    .get(bundleId)
    .lookup(schema.instance(SCOPES[scope]).table(table), "key", otherKey)
    .run();
  assert.ok(bundle);
  const found: unknown = bundle.key;
  return [found ?? []].flat().map((product) => {
    assert.ok(IsObject(product) && "_id" in product);
    return String(product._id);
  });
}

async function PluckedUp(
  source: Stream<Product>,
  otherKey: Case[0],
  bundleId: string,
) {
  const bundle = await schema
    .instance(INSTANCE)
    .table("bundles")
    .get(bundleId)
    .lookup(source.pluck(otherKey, "name"), "key", otherKey)
    .run();
  assert.ok(bundle);
  return bundle.key;
}

describe("lookup of the same rows in one instance and across instances", () => {
  before(async () => {
    await schema.createInstance(INSTANCE).run();
    const db = schema.instance(INSTANCE);
    for (const table of PLUCKED_TABLES) {
      await db.table(table).insert(PRODUCTS).run();
    }
    await db
      .table("bundles")
      .insert(
        [...CASES.values()].flat().map(([otherKey, key]) => {
          const _id = BundleId(otherKey, key);
          return key === undefined ? { _id } : { _id, key };
        }),
      )
      .run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  for (const [kind, cases] of CASES) {
    for (const [scope, table] of READS) {
      it(`answers by ${kind} each row once, ${scope}, on the ${table} table`, async () => {
        for (const [otherKey, key, ids] of cases) {
          const bundleId = BundleId(otherKey, key);
          const found = await LookedUpIds(scope, table, otherKey, bundleId);
          if (Array.isArray(key)) {
            assert.deepEqual(found.sort(), ids, bundleId);
          } else {
            assert.equal(found.length, Math.min(ids.length, 1), bundleId);
            assert.ok(
              found.every((id) => ids.includes(id)),
              bundleId,
            );
          }
        }
      });
    }
  }

  for (const [scope, table] of PLUCKED_READS) {
    it(`matches the field otherKey after a pluck, not the entries of the index of that name, ${scope}, on the ${table} table`, async () => {
      const products = schema.instance(SCOPES[scope]).table(table);
      const scanned = products.filter((product) => product.key("name").ne(""));
      for (const [otherKey, key] of [...CASES.values()].flat()) {
        const bundleId = BundleId(otherKey, key);
        assert.deepEqual(
          await PluckedUp(products, otherKey, bundleId),
          await PluckedUp(scanned, otherKey, bundleId),
          bundleId,
        );
      }
    });
  }
});
