import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

interface User {
  _id: string;
  team: string;
  phone?: string | null;
}

const schema = new Schema<{ users: User }>("test-stream-default", {
  users: { fields: { team: "string", phone: "string" }, indexes: {} },
});

describe("default() on a stream", () => {
  const users = schema.instance().table("users");

  before(async () => {
    await users.delete().run();
    await users
      .insert([
        { _id: "u1", team: "a", phone: "1" },
        { _id: "u2", team: "a", phone: null },
        { _id: "u3", team: "b" },
      ])
      .run();
  });
  after(async () => {
    await users.delete().run();
  });

  it("answers the fallback for a field that is null and for one the row lacks", async () => {
    const phones = await users.key("phone").default("none").run();
    assert.deepEqual(phones.sort(), ["1", "none", "none"]);
  });

  it("answers the fallback for each null a mapper answers", async () => {
    const phones = await users
      .map((user) => user.key("phone", null))
      .default("none")
      .run();
    assert.deepEqual(phones.sort(), ["1", "none", "none"]);
  });

  it("keeps the first of two fallbacks", async () => {
    const phones = await users.key("phone", "first").default("second").run();
    assert.deepEqual(phones.sort(), ["1", "first", "first"]);
  });

  it("answers the fallback of one row that is absent, and the row that is there", async () => {
    const fallback = { _id: "none", team: "none" };
    assert.deepEqual(await users.nth(9).default(fallback).run(), fallback);
    assert.equal(await users.get("u1").key("phone").default("none").run(), "1");
    assert.equal(
      await users.get("u3").key("phone").default("none").run(),
      "none",
    );
  });

  it("reads the rows of a group", async () => {
    const teams = await users
      .group("team", (rows, team) => ({
        team,
        phones: rows.key("phone").default("none").count(),
      }))
      .run();
    assert.deepEqual(teams, [
      { team: "a", phones: 2 },
      { team: "b", phones: 1 },
    ]);
  });
});
