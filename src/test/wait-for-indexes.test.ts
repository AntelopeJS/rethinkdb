import assert from "node:assert/strict";
import { r } from "rethinkdb-ts";
import { CROSS_INSTANCE, Schema } from "@antelopejs/interface-database/schema";

import { AdminConnection } from "../test-external/fixture";
import { Schemas } from "../implementations/database/schema";

const READY = "test-wait-for-indexes";
const REFUSED = "test-wait-for-indexes-refused";
const TABLE = "items";

function Define(id: string, unique: boolean) {
  return new Schema(id, {
    [TABLE]: { fields: { sku: "string" }, indexes: { sku: { unique } } },
  });
}

function EveryWait(schema: Schema) {
  return [
    schema.waitForIndexes(),
    schema.instance().waitForIndexes(),
    schema.instance("never-created").waitForIndexes(),
    schema.instance(CROSS_INSTANCE).waitForIndexes(),
  ];
}

describe("waitForIndexes", function () {
  this.timeout(20_000);
  let connection: Awaited<ReturnType<typeof AdminConnection>>;

  before(async () => {
    connection = await AdminConnection();
  });
  after(async () => {
    Schemas.unregister(REFUSED);
    await r.dbDrop(READY).run(connection);
    await connection.close();
  });

  it("resolves once the declared indexes are built, instead of rejecting as an unknown stage", async () => {
    const waits = EveryWait(Define(READY, false)).map((wait) => wait.run());
    assert.equal(await Promise.race(waits), undefined);
    const built: unknown = await r
      .db(READY)
      .table(TABLE)
      .indexStatus("sku__i")("ready")
      .run(connection);
    assert.deepEqual(built, [true]);
    assert.deepEqual(await Promise.all(waits), [
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("rejects with the registration error of a schema whose indexes are not built", async () => {
    for (const wait of EveryWait(Define(REFUSED, true))) {
      await assert.rejects(wait.run(), /cannot enforce unique/);
    }
  });
});
