import { expect } from "chai";
import type { Stream } from "@antelopejs/interface-database";
import type { Schema } from "@antelopejs/interface-database/schema";

import { type ErpRow, type ErpTables, Native, RegisterErp } from "./erp";
import { CustomerId } from "./fixture";

const ID = "lookup-by-list";

let erp: Schema<ErpTables>;

function Customers() {
  return erp.instance().table("customers");
}

async function LookedUp(
  tags: string[],
  otherKey: string,
  source: Stream<ErpRow> = Customers(),
) {
  await Native((table) => table("customers").insert({ id: ID, tags }));
  const found = await Customers()
    .get(ID)
    .lookup(source, "tags", otherKey)
    .run();
  return found?.tags;
}

async function PlainReads() {
  return Promise.all(
    [CustomerId(1), CustomerId(2)].map((id) => Customers().get(id).run()),
  );
}

describe("lookup of an external field holding a list of keys", () => {
  before(async () => {
    erp = await RegisterErp();
  });

  afterEach(async () => {
    await Native((table) => table("customers").get(ID).delete());
  });

  it("replaces the list with the rows its primary keys name", async () => {
    const rows = await LookedUp([CustomerId(2), CustomerId(1)], "_id");
    expect(rows).to.have.deep.members(await PlainReads());
  });

  it("replaces the list with the rows a native index finds", async () => {
    const emails = ["user2@example.com", "user1@example.com"];
    const rows = await LookedUp(emails, "email");
    expect(rows).to.have.deep.members(await PlainReads());
  });

  it("finds only the rows a filtered table keeps, not every row its keys name", async () => {
    const [first] = await PlainReads();
    const filtered = Customers().filter((row) =>
      row.key("email").eq("user1@example.com"),
    );
    const ids = [CustomerId(2), CustomerId(1)];
    expect(await LookedUp(ids, "_id", filtered)).to.deep.equal([first]);
  });

  it("replaces the list with every row a native index finds in a sorted table, not only one key's", async () => {
    const emails = ["user2@example.com", "user1@example.com"];
    const rows = await LookedUp(emails, "email", Customers().orderBy("name"));
    expect(rows).to.deep.equal(await PlainReads());
  });

  it("replaces the list with the matching row of a sorted page, not with every row a native index finds", async () => {
    const emails = ["user98@example.com", "user99@example.com"];
    const lastByName = await Customers().get(CustomerId(99)).run();
    const page = Customers().orderBy("name", "desc").slice(0, 1);
    expect(await LookedUp(emails, "email", page)).to.deep.equal([lastByName]);
  });
});
