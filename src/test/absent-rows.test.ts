import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

interface Note {
  _id: string;
  title: string;
  rank: number;
}

const schema = new Schema<{ notes: Note }>("test-absent-rows", {
  notes: { fields: { title: "string", rank: "number" }, indexes: {} },
});

function Notes() {
  return schema.instance().table("notes");
}

describe("A single row that is absent", () => {
  before(async () => {
    await Notes()
      .insert([
        { _id: "n1", title: "first", rank: 1 },
        { _id: "n2", title: "second", rank: 2 },
      ])
      .run();
  });
  after(async () => {
    await Notes().delete().run();
  });

  it("is no row past the end of a stream, instead of an index error", async () => {
    assert.equal(await Notes().orderBy("rank").nth(2).run(), undefined);
  });

  it("plucks nothing from a row that does not exist, instead of failing", async () => {
    assert.equal(await Notes().get("gone").pluck("title").run(), undefined);
  });
});
