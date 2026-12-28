import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

interface User {
  _id: string;
  team: string;
}

const schema = new Schema<{ users: User }>("test-distinct-do", {
  users: { fields: { team: "string" }, indexes: {} },
});

describe("do() after distinct()", () => {
  const users = schema.instance().table("users");

  before(async () => {
    await users.delete().run();
    await users
      .insert([
        { _id: "u1", team: "a" },
        { _id: "u2", team: "a" },
        { _id: "u3", team: "b" },
      ])
      .run();
  });
  after(async () => {
    await users.delete().run();
  });

  it("reads the whole list, not one document at a time", async () => {
    const count = await users
      .distinct()
      .do((all) => all.count())
      .run();
    assert.equal(count, 3);
  });

  it("still maps each value distinct(field) answers", async () => {
    const teams = await users
      .distinct("team")
      .map((team) => team.upcase())
      .run();
    assert.deepEqual(teams.sort(), ["A", "B"]);
  });
});
