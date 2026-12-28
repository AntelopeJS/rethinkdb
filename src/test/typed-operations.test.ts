import assert from "node:assert/strict";
import { ValueProxy } from "@antelopejs/interface-database";
import type { ExtractType } from "@antelopejs/interface-database/common";
import { Schema } from "@antelopejs/interface-database/schema";

const SCHEMA_ID = "typed-operations";
const INSTANCE = "one";
const BORN_AT = 5000;

interface Row {
  _id: string;
  name: string;
  suffix: string;
  tags: string[];
  more: string[];
  age: number;
  bornAt: Date;
  field: "name" | "suffix";
  low: number;
  high: number;
}

const schema = new Schema<{ rows: Row }>(SCHEMA_ID, {
  rows: {
    fields: {
      name: "string",
      suffix: "string",
      tags: "string[]",
      more: "string[]",
      age: "number",
      bornAt: "date",
      field: "string",
      low: "number",
      high: "number",
    },
    indexes: {},
  },
});

function Rows() {
  return schema.instance(INSTANCE).table("rows");
}

/** What `mapper` maps every row to. */
function Mapped<U>(
  mapper: (row: ValueProxy<Row>) => U,
): Promise<ExtractType<U>[]> {
  return Rows().map(mapper).run();
}

describe("the operations interface-database 0.3.0 types", () => {
  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await Rows()
      .insert({
        _id: "ada",
        name: "ada",
        suffix: "!",
        tags: ["a"],
        more: ["b"],
        age: 36,
        bornAt: new Date(BORN_AT),
        field: "name",
        low: 0,
        high: 10_000,
      })
      .run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it("add concatenates a string with a constant or a field", async () => {
    assert.deepEqual(await Mapped((row) => row.key("name").add("!")), ["ada!"]);
    assert.deepEqual(
      await Mapped((row) => row.key("name").add(row.key("suffix"))),
      ["ada!"],
    );
  });

  it("add concatenates a list with a constant or a field", async () => {
    assert.deepEqual(await Mapped((row) => row.key("tags").add(["x"])), [
      ["a", "x"],
    ]);
    assert.deepEqual(
      await Mapped((row) => row.key("tags").add(row.key("more"))),
      [["a", "b"]],
    );
  });

  it("add answers null for a null operand", async () => {
    assert.deepEqual(await Mapped((row) => row.key("age").add(null)), [null]);
  });

  it("during reads a number as milliseconds since the UNIX epoch", async () => {
    assert.deepEqual(
      await Mapped((row) => ({
        inside: row.key("bornAt").during(0, 10_000),
        low: row.key("bornAt").during(BORN_AT, 10_000),
        high: row.key("bornAt").during(0, BORN_AT),
        fields: row.key("bornAt").during(row.key("low"), row.key("high")),
        before: row.key("bornAt").during(6000, 10_000),
      })),
      [{ inside: true, low: true, high: false, fields: true, before: false }],
    );
  });

  it("eq and ne compare a missing field with undefined, instead of failing on it", async () => {
    const rows = Rows().cast<{ name?: string; phone?: string }>();
    assert.deepEqual(
      await rows
        .map((row) => ({
          hasName: row.key("name").ne(undefined),
          hasPhone: row.key("phone").ne(undefined),
          lacksPhone: row.key("phone").eq(undefined),
        }))
        .run(),
      [{ hasName: true, hasPhone: false, lacksPhone: true }],
    );
  });

  it("key reads the field a constant expression names", async () => {
    assert.deepEqual(
      await Rows().key(ValueProxy.constant<"name">("name")).run(),
      ["ada"],
    );
  });

  it("min and max compare strings and dates", async () => {
    assert.deepEqual(
      await Mapped(() => ({
        min: ValueProxy.constant(["b", "a"]).min(),
        max: ValueProxy.constant([new Date(5), new Date(9)]).max(),
      })),
      [{ min: "a", max: new Date(9) }],
    );
  });

  it("filter keeps a number unless it is 0", async () => {
    assert.deepEqual(
      await Mapped(() =>
        ValueProxy.constant([0, 1, 2]).filter((value) => value),
      ),
      [[1, 2]],
    );
  });
});
