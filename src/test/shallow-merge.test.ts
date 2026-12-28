import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

const INSTANCE = "one";
const PATCH = { size: { height: 2 } };

interface Box {
  _id: string;
  label: string;
  size: { width?: number; height?: number };
  patch: { size: { height: number } };
}

const schema = new Schema<{ boxes: Box }>("shallow-merge", {
  boxes: { fields: { label: "string" }, indexes: {} },
});

function Boxes() {
  return schema.instance(INSTANCE).table("boxes");
}

describe("merge of an object that holds a nested one", () => {
  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await Boxes()
      .insert({ _id: "b1", label: "kept", size: { width: 1 }, patch: PATCH })
      .run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it("replaces the nested object with a given one, not merging into it", async () => {
    const [box] = await Boxes()
      .map((row) => row.merge(PATCH))
      .run();
    assert.deepEqual(box.size, { height: 2 });
    assert.equal(box.label, "kept");
  });

  it("replaces the nested object with one read from the row", async () => {
    const [box] = await Boxes()
      .map((row) => row.merge(row.key("patch")))
      .run();
    assert.deepEqual(box.size, { height: 2 });
    assert.equal(box.label, "kept");
  });
});
