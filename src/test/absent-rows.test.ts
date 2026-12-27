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
    assert.equal(
      await Notes()
        .filter((note) => note.key("rank").gt(9))
        .nth(0)
        .run(),
      undefined,
    );
  });

  it("plucks nothing from a row that does not exist, instead of failing", async () => {
    assert.equal(await Notes().get("gone").pluck("title").run(), undefined);
    assert.equal(
      await Notes().orderBy("rank").nth(2).pluck("title").run(),
      undefined,
    );
    assert.deepEqual(await Notes().get("n1").pluck("title").run(), {
      title: "first",
    });
  });

  it("still answers the row at a position the stream has", async () => {
    assert.equal((await Notes().orderBy("rank").nth(1).run())?.title, "second");
  });
});
