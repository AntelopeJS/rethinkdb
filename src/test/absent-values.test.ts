import { mock } from "node:test";
import assert from "node:assert/strict";
import { CROSS_INSTANCE, Schema } from "@antelopejs/interface-database/schema";

import { Logger } from "../utils/logger";

interface User {
  _id: string;
}

interface Order {
  _id: string;
  userId?: string;
  status?: string;
  rank?: number | null;
  flagged?: number | null;
  pair?: (string | number | null)[];
}

const schema = new Schema<{ users: User; orders: Order }>(
  "test-absent-values",
  {
    users: { fields: {}, indexes: {} },
    orders: {
      fields: {
        userId: "string",
        status: "string",
        rank: "number",
        flagged: "number",
      },
      indexes: {
        rank: {},
        flagged: { crossInstance: true },
        pair: { fields: ["status", "rank"] },
      },
    },
  },
);

describe("a query over documents that lack a field", () => {
  const users = schema.instance().table("users");
  const orders = schema.instance().table("orders");
  const everyOrder = schema.instance(CROSS_INSTANCE).table("orders");

  before(async () => {
    await users.delete().run();
    await orders.delete().run();
    await users.insert([{ _id: "u1" }, { _id: "u2" }]).run();
    await orders
      .insert([
        { _id: "o1", userId: "u1", status: "open", rank: 1, flagged: 1 },
        { _id: "o2", status: "open", rank: null, flagged: null },
        { _id: "o3", rank: 9, flagged: 9 },
      ])
      .run();
  });
  beforeEach(() => {
    mock.method(Logger, "Warn", () => undefined);
  });
  afterEach(() => mock.restoreAll());
  after(async () => {
    await users.delete().run();
    await orders.delete().run();
  });

  it("joins the documents that have it", async () => {
    const joined = await users
      .join(
        orders,
        (user, order) => order.key("userId").eq(user.key("_id")),
        (user, order) => ({
          user: user.key("_id"),
          order: order.default({ _id: "none" }).key("_id"),
        }),
      )
      .run();
    assert.deepEqual(
      joined.map(({ user, order }) => `${user} ${order}`).sort(),
      ["u1 o1", "u2 none"],
    );
    const inner = await users
      .joinInner(
        orders,
        (user, order) => order.key("userId").eq(user.key("_id")),
        (user, order) => ({ user: user.key("_id"), order: order.key("_id") }),
      )
      .run();
    assert.deepEqual(inner, [{ user: "u1", order: "o1" }]);
  });

  it("counts and lists the distinct values of the documents that have it", async () => {
    assert.equal(await orders.count("status").run(), 1);
    assert.deepEqual(await orders.distinct("status").run(), ["open"]);
    assert.deepEqual(await orders.distinct("userId").run(), ["u1"]);
  });

  it("counts them inside a group", async () => {
    const groups = await orders
      .group("status", (rows) => ({ users: rows.count("userId") }))
      .run();
    assert.deepEqual(groups, [{ users: 0 }, { users: 1 }]);
  });

  for (const [name, read] of Object.entries({
    "in one instance": () => orders.between("rank", null, 5),
    "by a crossInstance index": () => everyOrder.between("flagged", null, 5),
    "across instances without an index": () =>
      everyOrder.between("rank", null, 5),
  })) {
    it(`reads a range that starts at null ${name}, a null included`, async () => {
      assert.deepEqual((await read().key("_id").run()).sort(), ["o1", "o2"]);
    });
  }

  it("reads a range of a compound index whose bound holds a null", async () => {
    const found = await orders
      .between("pair", ["open", null], ["open", 5])
      .key("_id")
      .run();
    assert.deepEqual(found.sort(), ["o1", "o2"]);
  });
});
