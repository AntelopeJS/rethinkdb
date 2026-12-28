import { expect } from "chai";
import { type Connection, r } from "rethinkdb-ts";
import {
  type ColumnDescription,
  DescribeRelations,
  Profile,
  SampleRows,
} from "@antelopejs/interface-database-catalog";

import { AdminConnection, CLIENT_DATABASE } from "./fixture";

const MIXED = "catalog_mixed";
const WIDE = "catalog_wide";
const SUITE_TIMEOUT_MS = 60_000;
/** More fields, and more rows, than a list the server holds unless a query raises its limit. */
const MANY = 101_000;
const FIELDS_PER_ROW = 1000;
const GRIN = "\u{1f600}";

function Relation(name: string): string {
  return `${CLIENT_DATABASE}.${name}`;
}

/** 20 rows: `tags` a list in 19 of them, and one kind of value per other field. */
const ROWS = Array.from({ length: 20 }, (_, n) => ({
  id: `row-${n}`,
  tags: n === 0 ? "x" : ["x"],
  empty: [],
  bytes: Buffer.from("bytes"),
  blobs: [Buffer.from("bytes")],
  pairs: ["x", 1],
  half: n < 10 ? "x" : 1,
  long: "a".repeat(199) + GRIN,
  exact: "a".repeat(198) + GRIN,
}));

describe("what the external catalog reads from a sample", function () {
  this.timeout(SUITE_TIMEOUT_MS);
  let connection: Connection;

  before(async () => {
    connection = await AdminConnection();
    const db = r.db(CLIENT_DATABASE);
    await db.tableCreate(MIXED).run(connection);
    await db.table(MIXED).insert(ROWS).run(connection);
    await db.tableCreate(WIDE).run(connection);
  });

  afterEach(async () => {
    await r
      .db(CLIENT_DATABASE)
      .table(WIDE)
      .delete({ durability: "soft" })
      .run(connection);
  });

  after(async () => {
    for (const name of [MIXED, WIDE]) {
      await r.db(CLIENT_DATABASE).tableDrop(name).run(connection);
    }
    await connection.close();
  });

  it("describes the columns of a table with more than 100,000 fields, not none", async () => {
    await r
      .db(CLIENT_DATABASE)
      .table(WIDE)
      .insert(
        Array.from({ length: MANY / FIELDS_PER_ROW }, (_, row) =>
          Object.fromEntries(
            Array.from({ length: FIELDS_PER_ROW }, (__, field) => [
              `f_${row}_${field}`,
              1,
            ]),
          ),
        ),
        { durability: "soft" },
      )
      .run(connection);
    const [wide] = await DescribeRelations([Relation(WIDE)]);
    expect(wide.columns).to.have.lengthOf(MANY + 1);
  });

  it("counts more than 100,000 distinct values of a column", async () => {
    await r
      .db(CLIENT_DATABASE)
      .table(WIDE)
      .insert(
        r.range(MANY).map((n) => ({ id: n.coerceTo("string") })),
        { durability: "soft" },
      )
      .run(connection);
    const { columns } = await Profile({ relation: Relation(WIDE) });
    expect(columns[0].distinct).to.deep.equal({ status: "ok", value: MANY });
    expect(columns[0].traits).to.include("identifier-like");
  });

  it("reads the elements of a column that holds one value that is no list", async () => {
    const [{ columns }] = await DescribeRelations([Relation(MIXED)]);
    const tags = columns.find((column) => column.name === "tags");
    expect(tags?.accepts).to.deep.equal([
      {
        declared: "string[]",
        lossy: "1 of 20 values are STRING and read as null",
      },
    ]);
  });

  it("says why no declaration reads a column", async () => {
    const [{ columns }] = await DescribeRelations([Relation(MIXED)]);
    const reasons = Object.fromEntries(
      columns
        .filter((column: ColumnDescription) => column.accepts.length === 0)
        .map((column) => [column.name, column.unsupported]),
    );
    expect(reasons).to.deep.equal({
      empty: "the sample holds no element of it",
      bytes: "values of type PTYPE<BINARY> are not supported",
      blobs: "elements of type PTYPE<BINARY> are not supported",
      pairs: "its elements are of more than one type: NUMBER 50% | STRING 50%",
      half: "no type covers 80% of the sampled values: NUMBER 50% | STRING 50%",
    });
  });

  it("cuts a text before a character it would halve, and keeps one that ends at the cut", async () => {
    const { rows } = await SampleRows({
      relation: Relation(MIXED),
      columns: ["long", "exact"],
      limit: 1,
    });
    expect(rows).to.deep.equal([
      [
        { text: "a".repeat(199), truncated: true },
        { text: "a".repeat(198) + GRIN, truncated: false },
      ],
    ]);
  });
});
