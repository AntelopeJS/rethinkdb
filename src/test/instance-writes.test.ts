import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type Query, Schema, ValueProxy } from "@antelopejs/interface-database";

interface NoteRecord {
  _id: string;
  tenant_id?: string;
  title: string;
  origin?: { tenant_id: string };
  patch?: { tenant_id: string; title: string } | null;
}

interface NoteTables {
  notes: NoteRecord;
}

const schema = new Schema<NoteTables>("test-instance-writes", {
  notes: { fields: { title: "string" }, indexes: {} },
});
const owner = schema.instance("owner").table("notes");
const other = schema.instance("other").table("notes");

const PATCH = { tenant_id: "other", title: "written" };

const WRITES: [string, (key: string) => Query<number>][] = [
  ["an update of one document", (key) => owner.get(key).update(PATCH)],
  ["an update of a whole instance", () => owner.update(PATCH)],
  [
    "an update of a filtered selection",
    (key) => owner.filter((note) => note.key("_id").eq(key)).update(PATCH),
  ],
  [
    "a function that builds a document",
    (key) =>
      owner.get(key).update((note) => ({
        tenant_id: note.key("patch").key("tenant_id"),
        title: "written",
      })),
  ],
  [
    "a function that answers a stored document",
    (key) => owner.get(key).update((note) => note.key("patch")),
  ],
  [
    "a function that merges a document into the row",
    (key) => owner.get(key).update((note) => note.merge(PATCH)),
  ],
  [
    "a function that answers a constant",
    (key) => owner.get(key).update(() => ValueProxy.constant(PATCH)),
  ],
  ["a replace", (key) => owner.get(key).replace(PATCH)],
];

const INSERTS: [string, (key: string) => Query<string[]>][] = [
  [
    "a document read from a row",
    (key) => owner.insert(owner.get(key).key("patch")),
  ],
  [
    "a list that holds a document read from a row",
    (key) => owner.insert([owner.get(key).key("patch")]),
  ],
  [
    "the documents of a query",
    () => owner.insert(owner.map((note) => note.key("patch"))),
  ],
];

async function insertNote(patch: NoteRecord["patch"] = PATCH) {
  const key = randomUUID();
  await owner.insert({ _id: key, title: "draft", patch }).run();
  return key;
}

describe("A write on one instance that names a tenant_id", () => {
  before(async () => {
    await schema.createInstance("owner").run();
    await schema.createInstance("other").run();
  });

  beforeEach(async () => {
    await owner.delete().run();
    await other.delete().run();
  });

  after(async () => {
    await schema.destroyInstance("owner").run();
    await schema.destroyInstance("other").run();
  });

  for (const [name, write] of WRITES) {
    it(`keeps the document in its instance for ${name}`, async () => {
      const key = await insertNote();
      assert.equal(await write(key).run(), 1);
      const stored = await owner.get(key).run();
      assert.equal(stored?.title, "written");
      assert.equal(stored.tenant_id, "owner");
      assert.deepEqual(await other.run(), []);
    });
  }

  for (const [name, insert] of INSERTS) {
    it(`stores ${name} in its instance`, async () => {
      const key = await insertNote();
      const [inserted] = await insert(key).run();
      const stored = await owner.get(inserted).run();
      assert.equal(stored?.title, "written");
      assert.equal(stored.tenant_id, "owner");
      assert.deepEqual(await other.run(), []);
    });
  }

  for (const conflict of ["update", "replace"] as const) {
    it(`keeps the row that an insert with conflict ${conflict} computes in its instance`, async () => {
      const key = await insertNote();
      const written = owner.map((note) => note.merge(PATCH));
      await owner.insert(written, { conflict }).run();
      const stored = await owner.get(key).run();
      assert.equal(stored?.title, "written");
      assert.equal(stored.tenant_id, "owner");
      assert.deepEqual(await other.run(), []);
    });
  }

  it("accepts a document written back as it was read", async () => {
    const key = await insertNote();
    const stored = await owner.get(key).run();
    assert.equal(await owner.get(key).update(stored).run(), 0);
    assert.equal(
      await owner
        .get(key)
        .update({ ...stored, title: "edited" })
        .run(),
      1,
    );
    assert.equal((await owner.get(key).run()).title, "edited");
  });

  it("writes a nested field of the same name", async () => {
    const key = await insertNote();
    const origin = { tenant_id: "other" };
    await owner.get(key).update({ origin }).run();
    assert.deepEqual((await owner.get(key).run()).origin, origin);
  });

  it("leaves the document as it is when a function answers null", async () => {
    const key = await insertNote(null);
    const patched: Query<number> = owner
      .get(key)
      .update((note) => note.key("patch"));
    assert.equal(await patched.run(), 0);
    assert.equal((await owner.get(key).run()).title, "draft");
  });
});
