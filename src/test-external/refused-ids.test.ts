import { expect } from "chai";
import type { Schema } from "@antelopejs/interface-database/schema";

import { type ErpRow, type ErpTables, Native, RegisterErp } from "./erp";
import { CustomerId } from "./fixture";

const REFUSED_IDS: [string, ErpRow[string]][] = [
  ["null", null],
  ["a document", { a: 1 }],
  ["a date", new Date(0)],
];

let erp: Schema<ErpTables>;

function Customers() {
  return erp.instance().table("customers");
}

async function Refusal(work: PromiseLike<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the write was expected to be refused");
}

describe("an _id that is no text of a key, written to an external RethinkDB table", () => {
  before(async () => {
    erp = await RegisterErp();
  });

  for (const [name, _id] of REFUSED_IDS) {
    it(`refuses ${name}, instead of storing the row under an empty key`, async () => {
      const before = await Customers().count().run();
      const insert = Customers().insert({ _id, name: "No key" });
      expect(await Refusal(insert.run())).to.contain("'_id'");
      expect(await Customers().count().run()).to.equal(before);
    });
  }

  it("refuses null in an update, which names no row", async () => {
    const id = CustomerId(141);
    const update = Customers().get(id).update({ _id: null, name: "Changed" });
    expect(await Refusal(update.run())).to.contain("'_id'");
    const stored = await Native<ErpRow | null>((table) =>
      table("customers").get(id),
    );
    expect(stored?.name).to.equal("Customer 141");
  });
});
