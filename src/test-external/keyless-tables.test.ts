import { expect } from "chai";
import { type Connection, r } from "rethinkdb-ts";
import { Schema } from "@antelopejs/interface-database/schema";

import { AdminConnection, CLIENT_DATABASE } from "./fixture";

interface Reading {
  _id: string;
  n: number;
}

const DATED = "keyless_dated";
const MIXED = "keyless_mixed";
const ROWS = {
  [DATED]: [1, 2].map((n) => ({ id: r.epochTime(n), n })),
  [MIXED]: [
    { id: 1, n: 1 },
    { id: "one", n: 2 },
  ],
};
const fields = { n: "number" };

describe("an external table whose primary keys no _id renders", () => {
  let connection: Connection;
  let schema: Schema<{ [DATED]: Reading; [MIXED]: Reading }>;

  async function Refusals(table: typeof DATED | typeof MIXED) {
    const rows = schema.instance().table(table);
    const one = rows.filter((row) => row.key("n").eq(1));
    const messages: string[] = [];
    for (const query of [rows.get("1"), one.delete(), one.update({ n: 3 })]) {
      await query.run().then(
        () => messages.push("answered"),
        (error: unknown) => messages.push(String(error)),
      );
    }
    return messages;
  }

  before(async () => {
    connection = await AdminConnection();
    const db = r.db(CLIENT_DATABASE);
    for (const [name, rows] of Object.entries(ROWS)) {
      await db.tableCreate(name).run(connection);
      await db.table(name).insert(rows).run(connection);
    }
    schema = new Schema("erp_keyless", {
      [DATED]: { fields, indexes: {} },
      [MIXED]: { fields, indexes: {} },
    });
  });

  after(async () => {
    for (const name of Object.keys(ROWS)) {
      await r.db(CLIENT_DATABASE).tableDrop(name).run(connection);
    }
    await connection.close();
  });

  it("names the one type of keys that are all dates, not several types", async () => {
    for (const message of await Refusals(DATED)) {
      expect(message).to.contain("its primary keys are of type PTYPE<TIME>");
      expect(message).to.not.contain("more than one type");
    }
  });

  it("refuses a write on filtered rows for their keys, before it reads them", async () => {
    const [read, ...writes] = await Refusals(MIXED);
    expect(read).to.contain("NUMBER to STRING, more than one type");
    for (const message of writes) {
      expect(message)
        .to.contain("cannot be written")
        .and.to.contain("NUMBER to STRING, more than one type");
    }
  });
});
