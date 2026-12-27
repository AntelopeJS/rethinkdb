import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database";
import { RunQuery } from "@antelopejs/interface-database/query";

const schema = new Schema("test-batch-refusal", {
  accounts: { fields: { balance: "number" }, indexes: {} },
});
const bank = schema.instance("bank");
const accounts = bank.table("accounts");

/**
 * The stages `bank.batch(queries)` records, which the import path `batch` of the interface builds.
 * @param {unknown[]} queries
 */
function BatchStages(queries) {
  return [
    ...bank.build(),
    { stage: "batch", options: undefined, args: queries },
  ];
}

describe("batch", () => {
  before(async () => {
    await schema.createInstance("bank").run();
    await accounts.delete().run();
    await accounts.insert({ _id: "a", balance: 10 }).run();
  });

  after(async () => {
    await schema.destroyInstance("bank").run();
  });

  it("refuses a batch before its first query, and says why", async () => {
    await assert.rejects(
      RunQuery(
        BatchStages([
          accounts.get("a").update({ balance: 0 }),
          accounts.insert({ _id: "b", balance: 10 }),
        ]),
      ),
      /A batch is not supported on RethinkDB, which has no transaction/,
    );

    assert.deepEqual(await accounts.pluck("_id", "balance").run(), [
      { _id: "a", balance: 10 },
    ]);
  });
});
