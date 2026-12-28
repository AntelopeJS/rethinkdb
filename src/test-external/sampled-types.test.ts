import { mock } from "node:test";

import { expect } from "chai";
import { r } from "rethinkdb-ts";
import { Schemas } from "@antelopejs/interface-database/schema";

import { Logger } from "../utils/logger";
import { RegisterErp } from "./erp";
import { AdminConnection, CLIENT_DATABASE } from "./fixture";

const TABLE = "row_shapes";
const SCHEMA = "erp_shapes";

/** Three row shapes. The first one, in the server's order, holds `value` with the last of its types. */
const ROWS = [
  { id: "1", code: 1, value: "text" },
  { id: "2", code: "one", value: 1 },
  { id: "3", value: "text" },
];

describe("the types an external RethinkDB registration samples", () => {
  before(async () => {
    const connection = await AdminConnection();
    try {
      const db = r.db(CLIENT_DATABASE);
      await db.tableCreate(TABLE).run(connection);
      await db.table(TABLE).insert(ROWS).run(connection);
    } finally {
      await connection.close();
    }
  });

  after(async () => {
    mock.restoreAll();
    Schemas.unregister(SCHEMA);
    const connection = await AdminConnection();
    try {
      await r.db(CLIENT_DATABASE).tableDrop(TABLE).run(connection);
    } finally {
      await connection.close();
    }
  });

  it("adds up a field over every row shape and names its types in order, instead of counting one shape or following the shapes", async () => {
    const warn = mock.method(Logger, "Warn", () => undefined);
    await RegisterErp(
      { [TABLE]: { fields: { value: "date" }, indexes: {} } },
      SCHEMA,
    );
    expect(warn.mock.calls.map((call) => call.arguments)).to.deep.equal([
      [
        `Field '${SCHEMA}.${TABLE}.value' is declared date, but 3 of 3 sampled values (100.0%) are NUMBER, STRING, which read as null`,
      ],
    ]);
  });
});
