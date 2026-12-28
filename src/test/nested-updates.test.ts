import assert from "node:assert/strict";
import { CROSS_INSTANCE, Schema } from "@antelopejs/interface-database/schema";

interface Size {
  width?: number;
  height?: number;
}

interface Box {
  _id: string;
  label: string;
  size: Size;
  tags: string[];
  patch: { size: Size };
}

const PATCH = { size: { height: 2 } };
const BOX: Box = {
  _id: "b1",
  label: "kept",
  size: { width: 1 },
  tags: ["a", "b"],
  patch: PATCH,
};

const schema = new Schema<{ boxes: Box }>("test-nested-updates", {
  boxes: { fields: { label: "string" }, indexes: {} },
});
const boxes = schema.instance().table("boxes");
const everyBox = schema.instance(CROSS_INSTANCE).table("boxes");

const WRITES = {
  "a document": () => boxes.get("b1").update(PATCH),
  "a function that builds a document": () =>
    boxes.get("b1").update((box) => ({ size: box.key("patch").key("size") })),
  "a function that answers a stored document": () =>
    boxes.get("b1").update((box) => box.key("patch")),
  "a function that merges into the row": () =>
    boxes.get("b1").update((box) => box.merge(PATCH)),
  "a document on a selection": () =>
    boxes.filter((box) => box.key("label").eq("kept")).update(PATCH),
  "a document across instances": () => everyBox.get("b1").update(PATCH),
  "an upsert": () =>
    boxes.insert({ _id: "b1", ...PATCH }, { conflict: "update" }),
};

describe("an update that names a nested object", () => {
  beforeEach(async () => {
    await boxes.delete().run();
    await boxes.insert(BOX).run();
  });
  after(() => boxes.delete().run());

  for (const [name, write] of Object.entries(WRITES)) {
    it(`replaces it whole and keeps the other fields, given ${name}`, async () => {
      await write().run();
      const { tenant_id: _tenantId, ...stored } = {
        tenant_id: "",
        ...(await boxes.get("b1").run()),
      };
      assert.deepEqual(stored, { ...BOX, ...PATCH });
    });
  }

  it("counts the rows it changed: none for an equal document, or an absent row", async () => {
    assert.equal(await boxes.get("b1").update({ size: BOX.size }).run(), 0);
    assert.equal(await everyBox.get("absent").update(PATCH).run(), 0);
    assert.equal(await boxes.update(PATCH).run(), 1);
  });

  it("rejects a change of the primary key", async () => {
    const renamed = boxes.get("b1").update({ _id: "b2", ...PATCH });
    await assert.rejects(renamed.run(), /Primary key `_id` cannot be changed/);
  });
});
