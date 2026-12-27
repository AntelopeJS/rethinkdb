import { expect } from "chai";
import { type Connection, r } from "rethinkdb-ts";
import { CheckReference } from "@antelopejs/interface-database-catalog";

import { AdminConnection, CLIENT_DATABASE } from "./fixture";

const CHILD = "reference_children";
const PARENT = "reference_parents";

const PARENT_ID = "p1";
const LONGEST_ID = "k".repeat(127);
const BINARY_ID = Buffer.from("bytes");
const NUL_CODE = "c\0d";

/** Values no index read takes as a key, or none the driver can send as the number it reads as. */
const UNREADABLE = {
  long: "x".repeat(128),
  huge: "9".repeat(400),
  document: { a: 1 },
  list: [{ a: 1 }],
  nullList: [null],
  nul: "a\0b",
};

let connection: Connection;

describe("the reference check of a field holding values that cannot be keys", () => {
  before(async () => {
    connection = await AdminConnection();
    const db = r.db(CLIENT_DATABASE);
    await db.tableCreate(CHILD).run(connection);
    await db.tableCreate(PARENT).run(connection);
    await db.table(PARENT).indexCreate("code").run(connection);
    await db.table(PARENT).indexWait().run(connection);
    await db
      .table(PARENT)
      .insert([
        { id: PARENT_ID, code: PARENT_ID },
        { id: LONGEST_ID, code: LONGEST_ID },
        { id: BINARY_ID, code: BINARY_ID },
        { id: "nul", code: NUL_CODE },
      ])
      .run(connection);
    const found = [PARENT_ID, LONGEST_ID];
    await db
      .table(CHILD)
      .insert([{ binary: BINARY_ID }, { nulCode: NUL_CODE }])
      .run(connection);
    await db
      .table(CHILD)
      .insert(
        Object.entries(UNREADABLE).flatMap(([field, value]) =>
          [...found, value].map((held) => ({ [field]: held })),
        ),
      )
      .run(connection);
  });

  after(async () => {
    const db = r.db(CLIENT_DATABASE);
    await db.tableDrop(CHILD).run(connection);
    await db.tableDrop(PARENT).run(connection);
    await connection.close();
  });

  for (const target of ["id", "code"]) {
    it(`finds a binary value in ${target}`, async () => {
      const measured = await CheckReference({
        from: { relation: `${CLIENT_DATABASE}.${CHILD}`, column: "binary" },
        to: { relation: `${CLIENT_DATABASE}.${PARENT}`, column: target },
      });
      expect(measured).to.have.nested.property("value.containment", 1);
    });
  }

  it("finds text holding a NUL in a secondary index, which stores it", async () => {
    const measured = await CheckReference({
      from: { relation: `${CLIENT_DATABASE}.${CHILD}`, column: "nulCode" },
      to: { relation: `${CLIENT_DATABASE}.${PARENT}`, column: "code" },
    });
    expect(measured).to.have.nested.property("value.containment", 1);
  });

  for (const field of Object.keys(UNREADABLE)) {
    for (const target of ["id", "code"]) {
      it(`counts a ${field} value as not found in ${target}, instead of failing the whole check`, async () => {
        const measured = await CheckReference({
          from: { relation: `${CLIENT_DATABASE}.${CHILD}`, column: field },
          to: { relation: `${CLIENT_DATABASE}.${PARENT}`, column: target },
        });
        expect(measured).to.have.property("status", "ok");
        expect(measured).to.have.nested.property("value.checkedRows", 3);
        expect(measured)
          .to.have.nested.property("value.containment")
          .closeTo(2 / 3, 1e-9);
      });
    }
  }
});
