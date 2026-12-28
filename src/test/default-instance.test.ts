import assert from "node:assert/strict";
import { r } from "rethinkdb-ts";
import { Schema } from "@antelopejs/interface-database";
import { RunQuery } from "@antelopejs/interface-rethinkdb";

import { IsNumber } from "../implementations/database/utils";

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
  for (const [text, id] of [
    ["longer than a primary key", "x".repeat(128)],
    ["whose bytes, not characters, exceed a primary key", "é".repeat(64)],
    ["holding NUL", "never\0created"],
    ["ending in half a surrogate pair", "never\ud800"],
  ]) {
    it(`refuses an instance id ${text} as unknown, not with the server's error`, async () => {
      await assert.rejects(
        schema.instance(id).table("notes").run(),
        /Instance '.*' of schema 'test-default-instance' does not exist; call createInstance first/,
      );
    });
  }
});

describe("Instances that another process creates and destroys", () => {
  after(() => RunQuery(registry.delete()));

  it(
    "serves and lists one created after this process read the registry",
    learnForeignInstance,
  );
  it(
    "looks one up by reading its own row, not the whole registry",
    lookUpOneInstance,
  );
});

const registry = r.db(SCHEMA_ID).table("__instances__");

async function registryRowsRead(): Promise<number> {
  const total = await RunQuery(
    r
      .db("rethinkdb")
      .table("stats")
      .filter({ db: SCHEMA_ID, table: "__instances__" })
      .getField("query_engine")
      .getField("read_docs_total")
      .sum(),
  );
  assert.ok(IsNumber(total));
  return total;
}

async function lookUpOneInstance() {
  await schema.instance().table("notes").run();
  const ids = Array.from({ length: 100 }, (_, index) => `crowd-${index}`);
  await RunQuery(
    registry.insert(ids.map((id) => ({ _id: id, instance_id: id }))),
  );
  const start = await registryRowsRead();
  await schema.instance("crowd-7").table("notes").run();
  await assert.rejects(schema.instance("absent").table("notes").run());
  const read = (await registryRowsRead()) - start;
  assert.ok(read <= 2, `read ${read} registry rows for 2 instances`);
}

async function useDefaultInstance() {
  const notes = schema.instance().table("notes");
  const [id] = await notes.insert({ title: "Learn models" }).run();
  assert.equal((await notes.get(id).run()).title, "Learn models");
  await notes.get(id).delete().run();
}

async function learnForeignInstance() {
  await schema.instance().table("notes").run();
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
