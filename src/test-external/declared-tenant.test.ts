import { expect } from "chai";
import { r } from "rethinkdb-ts";
import { Schema } from "@antelopejs/interface-database/schema";

import { type ErpRow, Native } from "./erp";
import { AdminConnection, CLIENT_DATABASE, WRITER_USER } from "./fixture";

const TABLE = "tenant_rows";

interface TenantRow {
  _id: string;
  tenant_id: string;
  name: string;
}

let schema: Schema<{ [TABLE]: TenantRow }>;

function Rows() {
  return schema.instance().table(TABLE);
}

function Stored(id: string): Promise<ErpRow | null> {
  return Native<ErpRow | null>((table) => table(TABLE).get(id));
}

describe("an external RethinkDB table that declares a tenant_id field", () => {
  before(async () => {
    const connection = await AdminConnection();
    const db = r.db(CLIENT_DATABASE);
    await db.tableCreate(TABLE).run(connection);
    await db
      .table(TABLE)
      .insert([
        { id: "a", tenant_id: "t1", name: "A" },
        { id: "b", tenant_id: "t1", name: "B" },
      ])
      .run(connection);
    await db
      .table(TABLE)
      .grant(WRITER_USER, { read: true, write: true })
      .run(connection);
    await connection.close();
    schema = new Schema("erp_tenant_rows", {
      [TABLE]: {
        fields: { _id: "string", tenant_id: "string", name: "string" },
        indexes: {},
      },
    });
  });

  after(async () => {
    const connection = await AdminConnection();
    await r.db(CLIENT_DATABASE).tableDrop(TABLE).run(connection);
    await connection.close();
  });

  it("keeps the tenant_id an upsert sends, not erased from the stored row", async () => {
    await Rows()
      .insert(
        { _id: "a", tenant_id: "t1", name: "Upserted" },
        { conflict: "replace" },
      )
      .run();
    expect(await Stored("a")).to.deep.equal({
      id: "a",
      tenant_id: "t1",
      name: "Upserted",
    });
  });

  it("stores the tenant_id an insert and an update send, not dropped without an error", async () => {
    await Rows().insert({ _id: "c", tenant_id: "t1", name: "C" }).run();
    expect(await Stored("c")).to.include({ tenant_id: "t1" });
    const moved = Rows().get("b").update({ tenant_id: "t2" });
    expect(await moved.run()).to.equal(1);
    expect(await Stored("b")).to.include({ tenant_id: "t2", name: "B" });
  });
});
