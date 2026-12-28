import assert from "node:assert/strict";
import {
  IsDuplicateKeyError,
  Schema,
  ValueProxy,
} from "@antelopejs/interface-database";

const INSTANCE = "one";

interface Note {
  _id: string;
  title: string;
  copy?: { title: string };
}

const schema = new Schema<{ notes: Note }>("computed-insert-keys", {
  notes: { fields: { title: "string" }, indexes: {} },
});

function Notes() {
  return schema.instance(INSTANCE).table("notes");
}

/** The titles of the rows `keys` name, one read per key, in their order. */
function TitlesOf(keys: string[]): Promise<string[]> {
  return Promise.all(
    keys.map(async (key) => (await Notes().get(key).run()).title),
  );
}

describe("The keys an insert of computed documents answers", () => {
  before(async () => {
    await schema.createInstance(INSTANCE).run();
  });

  beforeEach(async () => {
    await Notes().delete().run();
    await Notes()
      .insert([
        { _id: "n1", title: "one", copy: { title: "copy" } },
        { _id: "n2", title: "two", copy: { title: "copy" } },
        { _id: "n3", title: "three", copy: { title: "copy" } },
      ])
      .run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it("are one per row the query answers, not the first alone", async () => {
    const copies = Notes().map((note) => note.key("copy"));
    const keys = await Notes().insert(copies).run();
    assert.equal(new Set(keys).size, 3);
    assert.deepEqual(await TitlesOf(keys), ["copy", "copy", "copy"]);
  });

  it("are the keys the documents carry, not undefined", async () => {
    const written = Notes().map((note) => note.merge({ title: "again" }));
    const keys = await Notes().insert(written, { conflict: "update" }).run();
    assert.deepEqual([...keys].sort(), ["n1", "n2", "n3"]);
  });

  it("follow the order of a list that mixes given and computed documents", async () => {
    const keys = await Notes()
      .insert([
        { title: "first" },
        { _id: ValueProxy.constant("computed"), title: "second" },
        Notes().get("n1").key("copy"),
        { _id: "given", title: "fourth" },
      ])
      .run();
    assert.equal(keys[1], "computed");
    assert.equal(keys[3], "given");
    assert.deepEqual(await TitlesOf(keys), [
      "first",
      "second",
      "copy",
      "fourth",
    ]);
  });

  it("are refused with the duplicate key when a computed document has one", async () => {
    const same = Notes().map((note) => note.merge({ title: "again" }));
    await assert.rejects(Notes().insert(same).run(), IsDuplicateKeyError);
  });
});
