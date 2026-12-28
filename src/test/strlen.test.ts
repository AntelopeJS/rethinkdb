import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

interface Word {
  _id: string;
  text: string;
}

const LENGTHS = {
  "": 0,
  abc: 3,
  "\u00e9": 1,
  "e\u0301": 2,
  "\u0301": 1,
  "a\u{1f600}": 2,
  "e\u0301\u{1f600}\u65e5\u00e9": 5,
  "\u{1f468}\u200d\u{1f469}": 3,
  "\u0928\u093f": 2,
  "\u2764\ufe0f": 2,
};

const schema = new Schema<{ words: Word }>("test-strlen", {
  words: { fields: { text: "string" }, indexes: {} },
});

describe("strlen", () => {
  const words = schema.instance().table("words");

  before(async () => {
    await words.delete().run();
    await words
      .insert(Object.keys(LENGTHS).map((text, n) => ({ _id: `${n}`, text })))
      .run();
  });
  after(async () => {
    await words.delete().run();
  });

  it("counts codepoints, a combining mark as one of its own", async () => {
    const rows = await words
      .map((word) => ({
        text: word.key("text"),
        length: word.key("text").strlen(),
      }))
      .run();
    assert.deepEqual(
      Object.fromEntries(rows.map(({ text, length }) => [text, length])),
      LENGTHS,
    );
  });
});
