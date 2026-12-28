import { expect } from "chai";
import { r } from "rethinkdb-ts";
import type { Schema } from "@antelopejs/interface-database/schema";

import { type ErpTables, Native, RegisterErp } from "./erp";

const ID = "null-email";
const BOUND = "user2@example.com";

describe("a range of an external table that starts at null", () => {
  let erp: Schema<ErpTables>;

  before(async () => {
    erp = await RegisterErp();
    await Native((table) => table("customers").insert({ id: ID, email: null }));
  });

  after(async () => {
    await Native((table) => table("customers").get(ID).delete());
  });

  it("answers the rows below the other bound of an indexed field, a null included", async () => {
    const found = await erp
      .instance()
      .table("customers")
      .between("email", null, BOUND)
      .run();
    const below = await Native((table) =>
      table("customers").filter(r.row("email").lt(BOUND)).count(),
    );
    expect(found.map((row) => row._id)).to.include(ID);
    expect(found).to.have.lengthOf(below);
  });
});
