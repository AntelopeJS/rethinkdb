import assert from "node:assert/strict";
import { ValueProxy } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

const INSTANCE = "one";

interface Product {
  _id: string;
  name: string;
  note: string | null;
  color: string;
  tags: string[];
  soldAt: Date;
}

const schema = new Schema<{ products: Product }>("key-fallback", {
  products: {
    fields: {
      name: "string",
      note: "string",
      color: "string",
      tags: ["string"],
      soldAt: "date",
    },
    indexes: {},
  },
});

function Products() {
  return schema.instance(INSTANCE).table("products");
}

describe("key with a fallback", () => {
  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await Products()
      .insert([
        { _id: "p1", name: "Atlas" },
        { _id: "p2", name: "Bible", note: null },
        { _id: "p3", name: "Codex", note: "kept" },
      ])
      .run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it("gives each row of a stream the fallback for a null or missing field", async () => {
    const notes = await Products().key("note", "none").run();
    assert.deepEqual([...notes].sort(), ["kept", "none", "none"]);
  });

  it("gives each row of a stream the fallback for a field no row has", async () => {
    const colors = await Products().key("color", "plain").run();
    assert.deepEqual([...colors].sort(), ["plain", "plain", "plain"]);
  });

  it("gives a document the fallback for a null field", async () => {
    assert.equal(await Products().get("p2").key("note", "none").run(), "none");
  });

  it("gives a list, a date or an expression as the fallback, not a raw term the server refuses or reads as text", async () => {
    const missing = Products().getAll("p1");
    const soldAt = new Date(5);
    assert.deepEqual(await missing.key("tags", []).run(), [[]]);
    assert.deepEqual(await missing.key("tags", ["new"]).run(), [["new"]]);
    assert.deepEqual(await missing.key("soldAt", soldAt).run(), [soldAt]);
    assert.deepEqual(
      await missing.key("color", ValueProxy.constant("plain")).run(),
      ["plain"],
    );
    assert.deepEqual(await Products().get("p1").key("tags", ["new"]).run(), [
      "new",
    ]);
  });
});
