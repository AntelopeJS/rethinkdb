import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

interface Order {
  _id: string;
  customer?: string | null;
}

interface Customer {
  _id: string;
  code: string | null;
  alias: string | null;
}

const schema = new Schema<{ orders: Order; customers: Customer }>(
  "test-lookup-absent-key",
  {
    orders: { fields: { customer: "string" }, indexes: {} },
    customers: {
      fields: { code: "string", alias: "string" },
      indexes: { code: {} },
    },
  },
);

describe("lookup by a key the row lacks", () => {
  const orders = schema.instance().table("orders");
  const customers = schema.instance().table("customers");

  before(async () => {
    await orders.delete().run();
    await customers.delete().run();
    await orders
      .insert([
        { _id: "o1", customer: "c" },
        { _id: "o2", customer: null },
        { _id: "o3" },
        { _id: "o4", customer: "" },
      ])
      .run();
    await customers
      .insert([
        { _id: "named", code: "c", alias: "c" },
        { _id: "empty", code: "", alias: "" },
        { _id: "null", code: null, alias: null },
      ])
      .run();
  });
  after(async () => {
    await orders.delete().run();
    await customers.delete().run();
  });

  for (const field of ["code", "alias"] as const) {
    it(`finds no document by ${field}, neither one with an empty key nor one with a null`, async () => {
      const found = await orders
        .lookup(customers, "customer", field)
        .orderBy("_id")
        .run();
      assert.deepEqual(
        found.map((order) => order.customer?._id ?? null),
        ["named", null, null, "empty"],
      );
    });
  }

  it("finds no document for one order", async () => {
    const found = await orders
      .get("o3")
      .lookup(customers, "customer", "code")
      .run();
    assert.deepEqual(found, { _id: "o3", tenant_id: "", customer: null });
  });
});
