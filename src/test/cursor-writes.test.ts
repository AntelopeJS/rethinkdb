import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

interface Entry {
  _id: string;
  label: string;
}

const schema = new Schema<{ entries: Entry }>("test-cursor-writes", {
  entries: { fields: { label: "string" }, indexes: {} },
});

function Entries() {
  return schema.instance().table("entries");
}

async function Iterated<T>(rows: AsyncIterable<T>): Promise<T[]> {
  const read: T[] = [];
  for await (const row of rows) {
    read.push(row);
  }
  return read;
}

describe("A write read through a cursor", () => {
  before(async () => {
    await Entries().insert({ _id: "e1", label: "kept" }).run();
  });
  after(async () => {
    await Entries().delete().run();
  });

  it("is refused, instead of being dropped and answering the rows it selects", async () => {
    const writes = {
      insert: Entries().insert({ _id: "e2", label: "new" }),
      update: Entries().get("e1").update({ label: "changed" }),
      replace: Entries().get("e1").replace({ label: "changed" }),
      delete: Entries().get("e1").delete(),
    };
    for (const [stage, write] of Object.entries(writes)) {
      await assert.rejects(
        Iterated<string | number>(write),
        new RegExp(`'${stage}' stage writes`),
      );
    }
    assert.deepEqual(await Entries().pluck("_id", "label").run(), [
      { _id: "e1", label: "kept" },
    ]);
  });
});
