import assert from "node:assert/strict";
import { CROSS_INSTANCE, Schema } from "@antelopejs/interface-database/schema";

interface Size {
  width?: number;
  height?: number;
}

interface Contact {
  _id: string;
  name: string;
  email?: string;
  size: Size;
}

const CLEARED = { email: undefined };
const STORED: Contact = {
  _id: "c1",
  name: "kept",
  email: "a@x",
  size: { width: 1, height: 2 },
};

const schema = new Schema<{ contacts: Contact }>("test-undefined-fields", {
  contacts: { fields: { name: "string", email: "string" }, indexes: {} },
});
const contacts = schema.instance().table("contacts");
const everyContact = schema.instance(CROSS_INSTANCE).table("contacts");
const contact = contacts.get("c1");

const CLEARS = {
  "an update by a document": () => contact.update(CLEARED),
  "an update of a selection": () =>
    contacts.filter((row) => row.key("name").eq("kept")).update(CLEARED),
  "an update across instances": () => everyContact.get("c1").update(CLEARED),
  "an update by a function that builds a document": () =>
    contact.update(() => CLEARED),
  "an update by a function that merges into the row": () =>
    contact.update((row) => row.merge(CLEARED)),
  'an insert with conflict "update"': () =>
    contacts.insert(
      { _id: "c1", name: "kept", size: STORED.size, ...CLEARED },
      { conflict: "update" },
    ),
};

const NESTED_CLEARS = {
  "a document": () => contact.update({ size: { width: undefined, height: 2 } }),
  "a function that merges into the nested object": () =>
    contact.update((row) => ({
      size: row.key("size").merge({ width: undefined }),
    })),
  'an insert with conflict "update"': () =>
    contacts.insert(
      { _id: "c1", name: "kept", size: { width: undefined, height: 2 } },
      { conflict: "update" },
    ),
};

async function Stored() {
  const row = await contact.run();
  assert(row, "the row is gone");
  return row;
}

describe("a field written as undefined", () => {
  beforeEach(async () => {
    await contacts.delete().run();
    await contacts.insert(STORED).run();
  });
  after(() => contacts.delete().run());

  for (const [name, write] of Object.entries(CLEARS)) {
    it(`is cleared by ${name}, not kept, and the other fields stay`, async () => {
      await write().run();
      const { email, name: kept, size } = await Stored();
      assert.equal(email ?? null, null);
      assert.deepEqual(
        { name: kept, size },
        { name: "kept", size: STORED.size },
      );
    });
  }

  for (const [name, write] of Object.entries(NESTED_CLEARS)) {
    it(`is cleared inside a nested object, given ${name}`, async () => {
      await write().run();
      const { email, size } = await Stored();
      assert.equal(size.width ?? null, null);
      assert.deepEqual(
        { email, height: size.height },
        { email: "a@x", height: 2 },
      );
    });
  }

  it("is left out by a replace and by a plain insert, not stored as null", async () => {
    const { email: _email, ...rest } = STORED;
    await contact.replace({ ...rest, ...CLEARED }).run();
    assert(!("email" in (await Stored())));
    await contacts.delete().run();
    await contacts.insert({ ...rest, ...CLEARED }).run();
    assert(!("email" in (await Stored())));
  });

  it("never clears the key or the instance of the row", async () => {
    const written = { _id: undefined, tenant_id: undefined, name: "renamed" };
    assert.equal(await contact.update(written).run(), 1);
    assert.equal(
      await everyContact.update({ ...written, name: "again" }).run(),
      1,
    );
    assert.equal((await Stored()).name, "again");
    const [generated] = await contacts
      .insert({ ...STORED, _id: undefined }, { conflict: "update" })
      .run();
    assert.match(generated, /^[\da-f-]{36}$/);
  });
});
