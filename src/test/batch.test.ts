import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database";
import "@antelopejs/interface-database/batch";

interface Account {
  _id?: string;
  balance: number;
}

const schema = new Schema<{ accounts: Account }>("test-batch-refusal", {
  accounts: { fields: { balance: "number" }, indexes: {} },
});
const bank = schema.instance("bank");
const accounts = bank.table("accounts");

async function Refusal(batch: PromiseLike<unknown>): Promise<Error> {
  const [settled] = await Promise.allSettled([batch]);
  if (settled.status === "rejected" && settled.reason instanceof Error) {
    return settled.reason;
  }
  return expect.fail("the batch should have been refused");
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
    const error = await Refusal(
      bank
        .batch([
          accounts.get("a").update({ balance: 0 }),
          accounts.insert({ _id: "b", balance: 10 }),
        ])
        .run(),
    );

    expect(error.message)
      .to.contain("batch is not supported")
      .and.to.contain("no transaction");
    const rows = await accounts.run();
    expect(rows.map(({ _id, balance }) => [_id, balance])).to.deep.equal([
      ["a", 10],
    ]);
  });
});
