import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

interface User {
  _id: string;
  name: string;
  phone?: string | null;
}

const schema = new Schema<{ users: User }>("test-hasfields", {
  users: { fields: { name: "string", phone: "string" }, indexes: {} },
});

describe("hasfields", () => {
  const users = schema.instance().table("users");

  before(async () => {
    await users.delete().run();
    await users
      .insert([
        { _id: "null", name: "Ada", phone: null },
        { _id: "set", name: "Bob", phone: "1" },
        { _id: "absent", name: "Cy" },
      ])
      .run();
  });
  after(async () => {
    await users.delete().run();
  });

  it("finds a field that holds null, and not one the row lacks", async () => {
    const found = await users
      .filter((user) => user.hasfields("phone"))
      .key("_id")
      .run();
    assert.deepEqual(found.sort(), ["null", "set"]);
  });

  it("asks for every field it names", async () => {
    const found = await users
      .filter((user) => user.hasfields("name", "phone"))
      .key("_id")
      .run();
    assert.deepEqual(found.sort(), ["null", "set"]);
  });
});
