import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database";

interface NoteRecord {
  _id: string;
  title: string;
}

interface NoteTables {
  notes: NoteRecord;
}

const schema = new Schema<NoteTables>("test-default-instance", {
  notes: { fields: { title: "string" }, indexes: {} },
});

describe("Instances that were never created", () => {
  it("inserts and reads on the default instance", useDefaultInstance);
  it("refuses a named instance", refuseNamedInstance);
});

async function useDefaultInstance() {
  const notes = schema.instance().table("notes");
  const [id] = await notes.insert({ title: "Learn models" }).run();
  assert.equal((await notes.get(id).run()).title, "Learn models");
  await notes.get(id).delete().run();
}

async function refuseNamedInstance() {
  const notes = schema.instance("never-created").table("notes");
  const refusal = /Instance 'never-created' .* does not exist/;
  await assert.rejects(notes.insert({ title: "Refused" }).run(), refusal);
  await assert.rejects(notes.run(), refusal);
}
