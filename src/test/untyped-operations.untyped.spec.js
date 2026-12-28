import assert from "node:assert/strict";
import { ValueProxy } from "@antelopejs/interface-database";
import { CROSS_INSTANCE, Schema } from "@antelopejs/interface-database/schema";

const SCHEMA_ID = "untyped-operations";
const INSTANCE = "one";

const schema = new Schema(SCHEMA_ID, {
  rows: { fields: { name: "string", age: "number" }, indexes: {} },
});

function Rows() {
  return schema.instance(INSTANCE).table("rows");
}

describe("a stage a caller writes by hand, past the contract", () => {
  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await Rows().insert({ _id: "ada", name: "ada", age: 36 }).run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it("add sends every operand of a hand-written JSON stage", async () => {
    assert.deepEqual(
      await Rows()
        .map((row) => ({
          two: new ValueProxy({ stage: "add", args: [1, 2] }, row.key("age")),
          text: new ValueProxy(
            { stage: "add", args: ["x", "y"] },
            row.key("name").cast(),
          ),
        }))
        .run(),
      [{ two: 39, text: "adaxy" }],
    );
  });

  it("add answers its receiver for a hand-written JSON stage with no operand", async () => {
    assert.deepEqual(
      await Rows()
        .map(
          (row) => new ValueProxy({ stage: "add", args: [] }, row.key("age")),
        )
        .run(),
      [36],
    );
  });

  it("lookup refuses a plucked field that is no text, even when no row matches", async () => {
    await assert.rejects(
      Rows().lookup(Rows().pluck("_id", 4), "age", "_id").run(),
      /Invalid path argument `4`/,
    );
  });

  it("lookup finds nothing by a field the pluck leaves out, not the row the primary key holds", async () => {
    const [row] = await Rows().lookup(Rows().pluck("age"), "name", "_id").run();
    assert.equal(row.name, null);
  });

  it("update writes a field that another query answers", async () => {
    await Rows().insert({ _id: "bob", name: "bob", age: 1 }).run();
    const age = Rows().get("ada").key("age");
    await Rows().get("bob").update({ age }).run();
    const ages = Rows().map((row) => row.key("age"));
    assert.deepEqual(await ages.run(), [36, 36]);
    await Rows().get("bob").delete().run();
  });

  it("lookup reads a plucked table the schema does not declare", async () => {
    const registry = schema.instance(CROSS_INSTANCE).table("__instances__");
    const [row] = await Rows()
      .lookup(registry.pluck("_id"), "tenant_id", "_id")
      .run();
    assert.deepEqual(row.tenant_id, { _id: INSTANCE });
  });

  it("during refuses a hand-written stage with one bound", async () => {
    await assert.rejects(
      Rows()
        .map(
          (row) =>
            new ValueProxy({ stage: "date_during", args: [0] }, row.key("age")),
        )
        .run(),
      /Expected 3 arguments/,
    );
  });

  it("during refuses a hand-written stage with three bounds", async () => {
    await assert.rejects(
      Rows()
        .map(
          (row) =>
            new ValueProxy(
              { stage: "date_during", args: [0, 10_000, 5] },
              row.key("age"),
            ),
        )
        .run(),
      /Expected 3 arguments/,
    );
  });
});
