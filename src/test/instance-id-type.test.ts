import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

interface Item {
  _id: string;
}

type JavaScriptId = string | number | boolean | null | undefined;

interface UntypedCaller {
  createInstance(id: JavaScriptId): { run(): Promise<string> };
  destroyInstance(id: JavaScriptId): { run(): Promise<void> };
  listInstances(): { run(): Promise<string[]> };
}

const schema = new Schema<{ items: Item }>("instance-id-type", {
  items: { fields: {}, indexes: {} },
});
const caller: UntypedCaller = schema;

describe("createInstance from an untyped caller", () => {
  const cases: Array<[JavaScriptId, string]> = [
    [7, "number"],
    [null, "null"],
    [true, "boolean"],
  ];
  for (const [id, type] of cases) {
    it(`rejects the id ${String(id)}, naming its type ${type}, and registers nothing`, async () => {
      const before = await caller.listInstances().run();
      await assert.rejects(
        caller.createInstance(id).run(),
        new RegExp(`Instance id must be a string, got ${type}`),
      );
      assert.deepEqual(await caller.listInstances().run(), before);
    });
  }
});

describe("destroyInstance from an untyped caller", () => {
  it("rejects null, instead of deleting the rows of the default instance", async () => {
    const items = schema.instance().table("items");
    await items.insert({ _id: "kept" }).run();
    await assert.rejects(
      caller.destroyInstance(null).run(),
      /Instance id must be a string, got null/,
    );
    assert.equal(await items.count().run(), 1);
    await items.delete().run();
  });
});
