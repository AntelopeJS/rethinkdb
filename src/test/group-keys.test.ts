import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

interface Sale {
  _id: string;
  city: string;
  year?: number;
  item: { sku: string };
}

const schema = new Schema<{ sales: Sale }>("test-group-keys", {
  sales: {
    fields: { city: "string", year: "number", item: { sku: "string" } },
    indexes: {
      place: { fields: ["city"] },
      period: { fields: ["city", "year"] },
    },
  },
});

function Sales() {
  return schema.instance().table("sales");
}

async function GroupedBy(name: string) {
  const groups = await Sales()
    .group(name, (rows, key) => ({ key, count: rows.count() }))
    .run();
  return groups.sort((a, b) =>
    JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)),
  );
}

describe("group", () => {
  before(async () => {
    await Sales()
      .insert([
        { _id: "s1", city: "Lyon", year: 2025, item: { sku: "a" } },
        { _id: "s2", city: "Lyon", year: 2026, item: { sku: "b" } },
        { _id: "s3", city: "Lyon", year: 2026, item: { sku: "b" } },
        { _id: "s4", city: "Paris", item: { sku: "b" } },
      ])
      .run();
  });
  after(async () => {
    await Sales().delete().run();
  });

  it("groups by the field an index reads, not by a field named as the index", async () => {
    assert.deepEqual(await GroupedBy("place"), [
      { key: "Lyon", count: 3 },
      { key: "Paris", count: 1 },
    ]);
  });

  it("groups by every field of a compound index, a missing one as null", async () => {
    assert.deepEqual(await GroupedBy("period"), [
      { key: { city: "Lyon", year: 2025 }, count: 1 },
      { key: { city: "Lyon", year: 2026 }, count: 2 },
      { key: { city: "Paris", year: null }, count: 1 },
    ]);
  });

  it("groups by a nested path, not by a top-level key named item.sku", async () => {
    assert.deepEqual(await GroupedBy("item.sku"), [
      { key: "a", count: 1 },
      { key: "b", count: 3 },
    ]);
  });

  it("still groups by a plain field", async () => {
    assert.deepEqual(await GroupedBy("city"), [
      { key: "Lyon", count: 3 },
      { key: "Paris", count: 1 },
    ]);
  });
});
