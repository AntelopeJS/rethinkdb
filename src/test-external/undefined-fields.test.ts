import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { type ErpRow, Native } from "./erp";
import { CustomerId } from "./fixture";

interface Customer {
  _id: string;
  name: string;
  email?: string;
  segment?: string;
}

let schema: Schema<{ customers: Customer }>;

function Customers() {
  return schema.instance().table("customers");
}

function Stored(id: string): Promise<ErpRow | null> {
  return Native<ErpRow | null>((table) => table("customers").get(id));
}

describe("a field sent as undefined to an external RethinkDB table", () => {
  before(() => {
    schema = new Schema("erp_undefined_fields", {
      customers: {
        fields: {
          _id: "string",
          name: "string",
          email: "string",
          segment: "string",
        },
        indexes: {},
      },
    });
  });

  it("is cleared by an update, not kept, and the other fields stay", async () => {
    const id = CustomerId(131);
    const before = await Stored(id);
    expect(before?.email).to.be.a("string");
    const update = { name: "Renamed 131", email: undefined };
    expect(await Customers().get(id).update(update).run()).to.equal(1);
    expect(await Stored(id)).to.deep.equal({
      ...before,
      name: "Renamed 131",
      email: null,
    });
  });

  it('is cleared by an insert with conflict "update", not kept, and the other fields stay', async () => {
    const id = CustomerId(132);
    const before = await Stored(id);
    expect(before?.email).to.be.a("string");
    await Customers()
      .insert(
        { _id: id, name: "Merged 132", email: undefined },
        { conflict: "update" },
      )
      .run();
    expect(await Stored(id)).to.deep.equal({
      ...before,
      name: "Merged 132",
      email: null,
    });
  });

  it("is removed by a replace as a field left out is, not stored as null", async () => {
    const id = CustomerId(133);
    expect(await Stored(id)).to.have.property("email");
    const replacement = { name: "Replaced 133", email: undefined };
    await Customers().get(id).replace(replacement).run();
    const after = await Stored(id);
    expect(after).to.include({ name: "Replaced 133" });
    expect(after).to.not.have.property("email");
  });
});
