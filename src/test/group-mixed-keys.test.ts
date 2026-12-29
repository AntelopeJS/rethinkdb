import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

interface Reading {
  _id: string;
  value: unknown;
  other: unknown;
  list: unknown[];
  nested: unknown;
}

function Point(x: number, y: number) {
  return { $reql_type$: "GEOMETRY", type: "Point", coordinates: [x, y] };
}

function Binary(data: string) {
  return { $reql_type$: "BINARY", data };
}

/** Values the server orders in a circle, objects before binary before geometry before objects, and others. */
const VALUES: unknown[] = [
  { b: 1 },
  { a: 2 },
  { a: { b: [1] } },
  {},
  Binary("eg=="),
  Binary("/wA="),
  Point(1, 2),
  Point(3, 4),
  [Point(1, 2)],
  [1],
  new Date(0),
  1,
  "a",
  null,
];
/** Enough rows per value that the server reads the table in several parts and merges the groups. */
const PER_VALUE = 200;

const schema = new Schema<{ readings: Reading }>("test-group-mixed-keys", {
  readings: {
    fields: { value: "string", other: "any", list: "any[]", nested: "object" },
    indexes: { pair: { fields: ["value", "other"] } },
  },
});
const readings = schema.instance().table("readings");

async function GroupsBy(name: string) {
  const groups = await readings
    .group(name, (rows, key) => ({ key, count: rows.count() }))
    .run();
  return groups
    .map(({ key, count }) => `${JSON.stringify(key)} ${count}`)
    .sort();
}

describe("group by values the server cannot order together", () => {
  let rows: Reading[];

  before(async () => {
    await readings.delete().run();
    await readings
      .insert(
        Array.from({ length: VALUES.length * PER_VALUE }, (_, i) => {
          const value = VALUES[i % VALUES.length];
          return {
            _id: String(i),
            value,
            other: VALUES[Math.floor(i / PER_VALUE)],
            list: [value],
            nested: { list: [{ value }] },
          };
        }),
      )
      .run();
    rows = await readings.run();
  });

  after(() => readings.delete().run());

  for (const name of ["value", "list", "nested"] as const) {
    it(`answers each distinct ${name} as it is stored, with its count`, async () => {
      const stored = new Set(rows.map((row) => JSON.stringify(row[name])));
      assert.equal(stored.size, VALUES.length);
      assert.deepEqual(
        await GroupsBy(name),
        [...stored].map((key) => `${key} ${PER_VALUE}`).sort(),
      );
    });
  }

  it("answers each distinct pair of a compound index, with its count", async () => {
    const counts = new Map<string, number>();
    for (const { value, other } of rows) {
      const key = JSON.stringify({ other, value });
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    assert.deepEqual(
      await GroupsBy("pair"),
      [...counts].map(([key, count]) => `${key} ${count}`).sort(),
    );
  });

  it("groups a row that lacks the field with the rows that hold null", async () => {
    await readings.insert({ _id: "lacking" }).run();
    const groups = await GroupsBy("value");
    await readings.get("lacking").delete().run();
    assert.ok(groups.includes(`null ${PER_VALUE + 1}`));
  });
});
