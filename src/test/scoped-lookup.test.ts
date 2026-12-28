import assert from "node:assert/strict";
import type { Stream } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";
import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";

import { executeTermJson } from "../connection";
import { IsNumber } from "../implementations/database/utils";

const SCHEMA_ID = "scoped-lookup";
const INSTANCE = "one";
const OTHER_INSTANCE = "two";
const PRODUCT_COUNT = 240;
const SKU_COUNT = 40;
const READS_PER_MATCH = 2;
const LONG_TEXT = "x".repeat(300);
const NUL_TEXT = "p\u00001";

type Key = string | null;

interface Product {
  _id: string;
  sku?: Key;
  name: string;
  tenant_id?: string;
  byName?: never;
  pair?: never;
  tags?: string | string[];
}

interface Bundle {
  _id: string;
  key?: Key | Key[];
}

type Field = "_id" | "sku" | "byName" | "pair" | "tags";

const schema = new Schema<{ products: Product; bundles: Bundle }>(SCHEMA_ID, {
  products: {
    fields: { sku: "string", name: "string", tags: "string" },
    indexes: {
      sku: {},
      byName: { fields: ["name"] },
      pair: { fields: ["sku", "name"] },
      tags: { multi: true },
    },
  },
  bundles: { fields: { key: "string" }, indexes: {} },
});

function Sku(position: number): Key | undefined {
  const skus = [null, undefined, "", LONG_TEXT, NUL_TEXT];
  return position < skus.length ? skus[position] : `s${position % SKU_COUNT}`;
}

function ProductsOf(prefix: string): Product[] {
  return Array.from({ length: PRODUCT_COUNT }, (_, position) => {
    const sku = Sku(position);
    const text = `s${position % SKU_COUNT}`;
    const product: Product = {
      _id: `${prefix}${position}`,
      name: `name-${position}`,
      tags: position % 2 === 0 ? text : [text, "s7"],
    };
    if (sku !== undefined) {
      product.sku = sku;
    }
    return product;
  });
}

const KEYS = {
  "a single id": "p17",
  "a single sku": "s17",
  "a name": "name-17",
  "a pair of sku and name": ["s17", "name-17"],
  "a list of tags": ["s30", "s22"],
  "an unknown key": "nothing",
  "an id of another instance only": "q17",
  "a null field": null,
  "a missing field": undefined,
  "text longer than a primary key": LONG_TEXT,
  "text holding NUL": NUL_TEXT,
  "an empty list": [],
  "a list of ids": ["p90", "p3", "p201", "p44", "p150"],
  "a list of skus": ["s30", "s7", "s22", "s12"],
  "a list with duplicate and unknown keys": ["s9", "p8", "s9", "p8", "no"],
  "a list with an id of another instance": ["q5", "p5", "q6"],
  "a list holding null": ["s8", null, "p8"],
  "a list holding text longer than a primary key": ["p6", LONG_TEXT, "s6"],
} satisfies Record<string, Key | Key[] | undefined>;

function products() {
  return schema.instance(INSTANCE).table("products");
}

function bundles() {
  return schema.instance(INSTANCE).table("bundles");
}

async function LookedUp(name: string, field: Field) {
  const bundle = await bundles()
    .get(name)
    .lookup(products(), "key", field)
    .run();
  return bundle?.key;
}

function everyProduct() {
  return products().filter((product) => product.key("tenant_id").eq(INSTANCE));
}

async function Scanned(name: string, field: Field) {
  const bundle = await bundles()
    .get(name)
    .lookup(everyProduct(), "key", field)
    .run();
  return bundle?.key;
}

async function PluckedUp(
  name: string,
  field: Field,
  source: Stream<Product> = products(),
) {
  const bundle = await bundles()
    .get(name)
    .lookup(source.pluck(field, "name"), "key", field)
    .run();
  return bundle?.key;
}

async function DocumentsRead(): Promise<number> {
  const stats: TermJson = [
    TermType.FILTER,
    [
      [TermType.TABLE, [[TermType.DB, ["rethinkdb"]], "stats"]],
      { db: SCHEMA_ID, table: "products" },
    ],
  ];
  const engines: TermJson = [TermType.BRACKET, [stats, "query_engine"]];
  const total: unknown = await executeTermJson([
    TermType.SUM,
    [engines, "read_docs_total"],
  ]);
  assert.ok(IsNumber(total));
  return total;
}

describe("lookup into a table scoped to one instance", () => {
  before(async () => {
    for (const [instance, prefix] of [
      [INSTANCE, "p"],
      [OTHER_INSTANCE, "q"],
    ]) {
      await schema.createInstance(instance).run();
      await schema
        .instance(instance)
        .table("products")
        .insert(ProductsOf(prefix))
        .run();
    }
    await bundles()
      .insert(
        Object.entries(KEYS).map(([name, key]) =>
          key === undefined ? { _id: name } : { _id: name, key },
        ),
      )
      .run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
    await schema.destroyInstance(OTHER_INSTANCE).run();
  });

  for (const [field, name, matches] of [
    ["_id", "a single id", 1],
    ["_id", "a list of ids", 5],
    ["_id", "an unknown key", 0],
    ["sku", "a single sku", 6],
    ["sku", "a list of skus", 24],
    ["sku", "an unknown key", 0],
    ["byName", "a name", 1],
    ["pair", "a pair of sku and name", 1],
    ["pair", "an unknown key", 0],
    ["tags", "a single sku", 6],
    ["tags", "a list of tags", 12],
  ] as const) {
    const isPlucked = name === "a list of ids" || name === "a list of skus";
    for (const [kind, lookUp] of [
      ["documents", LookedUp] as const,
      ...(isPlucked ? [["plucked documents", PluckedUp] as const] : []),
    ]) {
      it(`reads the ${kind} ${field} matches for ${name}, not the whole instance`, async () => {
        const start = await DocumentsRead();
        const found = await lookUp(name, field);
        const read = (await DocumentsRead()) - start;
        const rows = [found ?? []].flat();
        assert.equal(
          rows.length,
          Array.isArray(found) ? matches : Math.min(matches, 1),
        );
        assert.ok(
          read <= matches * READS_PER_MATCH,
          `read ${read} documents for ${matches} matches`,
        );
      });
    }
  }

  it("looks up only the plucked documents of a getAll, not the whole instance", async () => {
    const selected = products().getAll(["p3", "p44", "p7"]);
    const found = await PluckedUp("a list of ids", "_id", selected);
    assert.equal([found].flat().length, 2);
    assert.equal(await PluckedUp("a single id", "_id", selected), null);
  });

  for (const [field, mistake] of [
    ["_id", "a duplicate, a refused key or another instance's id"],
    ["sku", "rows grouped by key, a duplicate or a refused key"],
  ] as const) {
    it(`answers by ${field} the rows of a scan in its order, not ${mistake}`, async () => {
      for (const name of Object.keys(KEYS)) {
        assert.deepEqual(
          await LookedUp(name, field),
          await Scanned(name, field),
          name,
        );
        assert.deepEqual(
          await PluckedUp(name, field),
          await PluckedUp(name, field, everyProduct()),
          `${name}, plucked`,
        );
      }
    });
  }
});
