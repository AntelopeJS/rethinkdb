import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

interface Patch {
  title: string;
}

interface Note {
  _id: string;
  title?: string;
  body?: string;
  patch?: Patch;
}

const INSTANCE = "one";
const schema = new Schema<{ notes: Note }>("test-computed-replace", {
  notes: {
    fields: { title: "string", body: "string", patch: "object" },
    indexes: {},
  },
});

describe("replace by a document the server computes", () => {
  const notes = schema.instance(INSTANCE).table("notes");

  before(async () => {
    await schema.createInstance(INSTANCE).run();
  });
  beforeEach(async () => {
    await notes.delete().run();
    await notes
      .insert([
        { _id: "n1", title: "first", body: "text" },
        { _id: "n2", title: "second", patch: { title: "patched" } },
      ])
      .run();
  });
  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it("writes a document read from another row, under the row's own key and instance", async () => {
    const patch = notes.get("n2").key("patch");
    assert.equal(await notes.get("n1").replace(patch).run(), 1);
    assert.deepEqual(await notes.get("n1").run(), {
      _id: "n1",
      title: "patched",
      tenant_id: INSTANCE,
    });
  });

  it("writes a whole other row without taking its key", async () => {
    assert.equal(await notes.get("n1").replace(notes.get("n2")).run(), 1);
    assert.equal(await notes.get("n1").key("title").run(), "second");
    assert.equal(await notes.count().run(), 2);
  });

  it("rejects when the document it reads does not exist, and keeps the row", async () => {
    await assert.rejects(notes.get("n1").replace(notes.get("gone")).run());
    assert.equal(await notes.get("n1").key("title").run(), "first");
  });
});
