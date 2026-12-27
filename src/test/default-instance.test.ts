import assert from "node:assert/strict";
import { r } from "rethinkdb-ts";
import { Schema } from "@antelopejs/interface-database";
import { RunQuery } from "@antelopejs/interface-rethinkdb";

interface NoteRecord {
  _id: string;
  title: string;
}

interface NoteTables {
  notes: NoteRecord;
}

const SCHEMA_ID = "test-default-instance";

const schema = new Schema<NoteTables>(SCHEMA_ID, {
  notes: { fields: { title: "string" }, indexes: {} },
});

describe("Instances that were never created", () => {
  it("inserts and reads on the default instance", useDefaultInstance);
  it("refuses a named instance", refuseNamedInstance);
});

describe("Instances that another process creates and destroys", () => {
  it(
    "serves and lists one created after this process read the registry",
    learnForeignInstance,
  );
});

async function useDefaultInstance() {
  const notes = schema.instance().table("notes");
  const [id] = await notes.insert({ title: "Learn models" }).run();
  assert.equal((await notes.get(id).run()).title, "Learn models");
  await notes.get(id).delete().run();
}

async function learnForeignInstance() {
  await schema.instance().table("notes").run();
  const registry = r.db(SCHEMA_ID).table("__instances__");
  await RunQuery(registry.insert({ _id: "foreign", instance_id: "foreign" }));
  const notes = schema.instance("foreign").table("notes");
  const listed = await schema.listInstances().run();
  const count = await schema
    .instance()
    .table("notes")
    .union(notes)
    .count()
    .run();
  const stored = await notes.run();
  await RunQuery(registry.get("foreign").delete());

  assert.deepEqual(listed, ["foreign"]);
  assert.equal(count, 0);
  assert.deepEqual(stored, []);
  assert.deepEqual(await schema.listInstances().run(), []);
}

async function refuseNamedInstance() {
  const notes = schema.instance("never-created").table("notes");
  const refusal = /Instance 'never-created' .* does not exist/;
  await assert.rejects(notes.insert({ title: "Refused" }).run(), refusal);
  await assert.rejects(notes.run(), refusal);
}
