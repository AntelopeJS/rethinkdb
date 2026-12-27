import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

interface Entry {
  _id: string;
  label: string;
  size?: number;
}

const schema = new Schema<{ entries: Entry }>("test-cursor-refusals", {
  entries: { fields: { label: "string", size: "number" }, indexes: {} },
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

describe("A query a cursor cannot answer", () => {
  before(async () => {
    await Entries().insert({ _id: "e1", label: "kept" }).run();
  });
  after(async () => {
    await Entries().delete().run();
  });

  it("rejects with the server's error, instead of ending as if there were no rows", async () => {
    const sizes = Entries().map((entry) => entry.key("size"));
    await assert.rejects(sizes.run(), /No attribute `size`/);
    await assert.rejects(Iterated(sizes), /No attribute `size`/);
    await assert.rejects(
      Iterated(Entries().getAll("x", "undeclared")),
      /Index `undeclared` was not found/,
    );
  });
});
