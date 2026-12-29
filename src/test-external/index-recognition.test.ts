import { mock } from "node:test";
import { expect } from "chai";
import { type Connection, r } from "rethinkdb-ts";
import { TermType } from "rethinkdb-ts/lib/proto/enums";
import { Schema } from "@antelopejs/interface-database/schema";

import {
  Schemas,
  WaitForSchemaReady,
} from "../implementations/database/schema";
import { SelectionQuery } from "../implementations/database/selection";
import { Logger } from "../utils/logger";
import { AdminConnection, CLIENT_DATABASE } from "./fixture";

const TABLE = "index_recognition";
const SCHEMA = "erp_index_recognition";
const LONG_INDEX = ["customer_id", "ordered_at", "status", "warehouse_id"];

interface Order {
  _id: string;
  email: string;
  tags: string[] | string;
  codes: string;
}

describe("the indexes of an external table a declaration can use", () => {
  let connection: Connection;
  let schema: Schema<{ [TABLE]: Order }>;
  const warnings: string[] = [];

  before(async () => {
    connection = await AdminConnection();
    const db = r.db(CLIENT_DATABASE);
    await db.tableCreate(TABLE).run(connection);
    const table = db.table(TABLE);
    await table.indexCreate("email_list", [r.row("email")]).run(connection);
    await table
      .indexCreate(
        "long",
        LONG_INDEX.map((field) => r.row(field)),
      )
      .run(connection);
    await table.indexCreate("tags").run(connection);
    await table.indexCreate("codes", { multi: true }).run(connection);
    await table.indexWait().run(connection);
    await table
      .insert({ id: "o1", email: "a@x", tags: ["t"], codes: "c" })
      .run(connection);
    const warn = mock.method(Logger, "Warn", () => undefined);
    schema = new Schema(SCHEMA, {
      [TABLE]: {
        fields: {
          _id: "string",
          email: "string",
          tags: "string[]",
          codes: "string",
        },
        indexes: {
          email: {},
          long: { fields: LONG_INDEX },
          tags: { multi: true },
          codes: {},
        },
      },
    });
    await WaitForSchemaReady(SCHEMA);
    warnings.push(...warn.mock.calls.map((call) => String(call.arguments[0])));
    warn.mock.restore();
  });

  after(async () => {
    Schemas.unregister(SCHEMA);
    await r.db(CLIENT_DATABASE).tableDrop(TABLE).run(connection);
    await connection.close();
  });

  it("does not read an index over a list of one field as one over the field", async () => {
    const found = await schema
      .instance()
      .table(TABLE)
      .getAll("a@x", "email")
      .key("_id")
      .run();
    expect(found).to.deep.equal(["o1"]);
  });

  it("reads through an index whose definition the server prints on several lines", () => {
    const key = ["c1", "2026", "paid", "w1"];
    const query = schema.instance().table(TABLE).getAll([key], "long").count();
    const term = SelectionQuery.decode(
      query.build(),
      SelectionQuery.newContext(),
    ).buildTerm();
    const table = [TermType.TABLE, [[TermType.DB, [CLIENT_DATABASE]], TABLE]];
    expect(term).to.deep.equal([
      TermType.COUNT,
      [
        [
          TermType.GET_ALL,
          [table, [TermType.MAKE_ARRAY, key]],
          { index: "long" },
        ],
      ],
    ]);
  });

  it("warns of an index that differs only by its multi option", () => {
    const of = (index: string) =>
      warnings.filter((warning) => warning.startsWith(`Index '${index}'`));
    expect(of("tags")).to.have.lengthOf(1);
    expect(of("tags")[0]).to.contain("(tags) with multi: true");
    expect(of("codes")).to.have.lengthOf(1);
    expect(of("codes")[0]).to.contain("(codes) without multi: true");
    expect(of("email")[0]).to.contain("no index over (email):");
    expect(of("long")).to.deep.equal([]);
  });
});
