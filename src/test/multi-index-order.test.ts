import assert from "node:assert/strict";
import { CROSS_INSTANCE, Schema } from "@antelopejs/interface-database/schema";

interface Post {
  _id: string;
  tags: string[];
}

const schema = new Schema<{ posts: Post }>("test-multi-index-order", {
  posts: {
    fields: { tags: ["string"] },
    indexes: { tags: { multi: true, crossInstance: true } },
  },
});

describe("orderBy by a multi index across instances", () => {
  const posts = schema.instance(CROSS_INSTANCE).table("posts");

  before(async () => {
    await schema
      .instance()
      .table("posts")
      .insert([
        { _id: "p1", tags: ["b", "c"] },
        { _id: "p2", tags: [] },
        { _id: "p3", tags: ["a"] },
      ])
      .run();
  });
  after(async () => {
    await posts.delete().run();
  });

  it("answers each row once, not once per element of the field", async () => {
    const ordered = await posts.orderBy("tags").run();
    assert.deepEqual(
      ordered.map((post) => post._id),
      ["p2", "p3", "p1"],
    );
  });
});
