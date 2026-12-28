import assert from "node:assert/strict";
import { r } from "rethinkdb-ts";
import { Schema } from "@antelopejs/interface-database/schema";

import { RunQuery } from "../implementations/rethinkdb";

interface Order {
  _id: string;
  n: number;
  status: string;
}

const SCHEMA_ID = "test-array-limit";
const TABLE = "orders";
/** One more than the server lets a list hold unless the query raises its limit. */
const ROWS = 100_001;
const SEED_TIMEOUT_MS = 120_000;

const schema = new Schema<{ [TABLE]: Order }>(SCHEMA_ID, {
  [TABLE]: { fields: { n: "number", status: "string" }, indexes: {} },
});

describe("Reads of more than 100,000 documents", function () {
  this.timeout(SEED_TIMEOUT_MS);
  const orders = schema.instance().table(TABLE);

  before(async () => {
    await orders.delete().run();
    await RunQuery(
      r
        .db(SCHEMA_ID)
        .table(TABLE)
        .insert(
          r.range(ROWS).map((n) => ({
            _id: n.coerceTo("string"),
            n,
            status: r.branch(n.mod(2).eq(0), "even", "odd"),
            tenant_id: "",
          })),
          { durability: "soft" },
        ),
    );
  });
  after(async () => {
    await orders.delete().run();
  });

  it("answers the first page of a sort without an index", async () => {
    const page = await orders.orderBy("n", "desc").slice(0, 2).run();
    assert.deepEqual(
      page.map((order) => order.n),
      [ROWS - 1, ROWS - 2],
    );
  });

  it("answers a sort read through a cursor", async () => {
    for await (const order of orders.orderBy("n")) {
      assert.equal(order.n, 0);
      break;
    }
  });

  it("answers the count of each group", async () => {
    const groups = await orders
      .group("status", (rows, status) => ({ status, count: rows.count() }))
      .run();
    assert.deepEqual(groups, [
      { status: "even", count: 50_001 },
      { status: "odd", count: 50_000 },
    ]);
  });
});
