import { r } from "rethinkdb-ts";
import { expect } from "chai";
import type { Stream, ValueProxy } from "@antelopejs/interface-database";
import type { Schema } from "@antelopejs/interface-database/schema";

import { type ErpRow, type ErpTables, Native, RegisterErp } from "./erp";
import { AdminConnection, CLIENT_DATABASE } from "./fixture";

const TABLE = "shipments";
const PRIMARY_KEY = "code";
const CUSTOMERS = "customers";
const CARRIERS = ["air", "rail", "road"];
const SHIPMENT_COUNT = 900;
const LANE_EVERY = 10;
const PAGE_SIZE = 50;
const NOTE_LENGTH = 2000;
const SUITE_TIMEOUT_MS = 60_000;

let shipments: Schema<ErpTables>;

function shipment(position: number) {
  const row = {
    [PRIMARY_KEY]: `shipment-${(position * 7) % SHIPMENT_COUNT}`,
    carrier: CARRIERS[position % CARRIERS.length],
    note: "x".repeat(NOTE_LENGTH),
  };
  return position % LANE_EVERY === 0 ? { ...row, lane: "north" } : row;
}

async function createShipments() {
  const connection = await AdminConnection();
  const db = r.db(CLIENT_DATABASE);
  try {
    await db.tableCreate(TABLE, { primaryKey: PRIMARY_KEY }).run(connection);
    await db.table(TABLE).indexCreate("lane").run(connection);
    await db.table(TABLE).indexWait().run(connection);
    await db
      .table(TABLE)
      .insert(
        Array.from({ length: SHIPMENT_COUNT }, (_, position) =>
          shipment(position),
        ),
      )
      .run(connection);
  } finally {
    await connection.close();
  }
}

async function dropShipments() {
  const connection = await AdminConnection();
  try {
    await r.db(CLIENT_DATABASE).tableDrop(TABLE).run(connection);
  } finally {
    await connection.close();
  }
}

async function listEveryPageWhileRowsGrow(
  read: () => Stream<ErpRow>,
  field: string,
  total: number,
): Promise<string[]> {
  const listed: string[] = [];
  for (let offset = 0; offset < total; offset += PAGE_SIZE) {
    const ids: string[] = await read()
      .orderBy(field)
      .slice(offset, PAGE_SIZE)
      .key("_id")
      .cast<string>()
      .run();
    listed.push(...ids);
    await Native((table) =>
      table(TABLE)
        .getAll(...ids)
        .update({ note: "x".repeat(3 * NOTE_LENGTH) }),
    );
  }
  return listed;
}

describe("pages of external rows that share the sorted value", function () {
  this.timeout(SUITE_TIMEOUT_MS);
  beforeEach(async () => {
    await createShipments();
    shipments = await RegisterErp(
      {
        [TABLE]: {
          fields: {
            _id: "string",
            code: "string",
            carrier: "string",
            lane: "string",
            note: "string",
          },
          indexes: {},
        },
        [CUSTOMERS]: {
          fields: { _id: "string", id: "string", name: "string" },
          indexes: {},
        },
      },
      "erp-sorted-pages",
    );
  });
  afterEach(dropShipments);

  for (const [field, sort] of [
    ["carrier", "a field no index holds"],
    ["lane", "an index that leaves most rows out"],
  ]) {
    it(`hold each row once, sorted on ${sort}, when a write lands between two pages`, async () => {
      const listed = await listEveryPageWhileRowsGrow(
        () => shipments.instance().table(TABLE),
        field,
        SHIPMENT_COUNT,
      );
      expect(new Set(listed).size, "distinct rows listed").to.equal(
        SHIPMENT_COUNT,
      );
    });
  }

  it("hold each row of a union of tables with different primary keys once, when a write lands between two pages", async () => {
    const instance = shipments.instance();
    const customers = instance.table(CUSTOMERS);
    const total = SHIPMENT_COUNT + (await customers.count().run());
    const listed = await listEveryPageWhileRowsGrow(
      () => instance.table(TABLE).union(customers),
      "carrier",
      total,
    );
    expect(new Set(listed).size, "distinct rows listed").to.equal(total);
  });
});

const READINGS = "readings";
const INDEXED_COUNT = 3000;
const UNINDEXED_COUNT = 60;
const KIND_COUNT = 100;
const KIND = 3;
const PAGE = 10;
/** The 50 rows just past the first page, and the row of `KIND` just past 15 others of that kind. */
const ZERO_DIVISORS = [
  ...Array.from({ length: 50 }, (_, offset) => PAGE + offset),
  15 * KIND_COUNT + KIND,
];

interface Reading {
  id: string;
  kind: number;
  divisor: number;
  label: string;
  position?: number | null;
}

/** Rows the index on `position` holds, then as many that hold null there as that miss it. */
const readings = Array.from(
  { length: INDEXED_COUNT + UNINDEXED_COUNT },
  (_, place): Reading => {
    const row = {
      id: `reading-${String((place * 7) % 3061).padStart(4, "0")}`,
      kind: place % KIND_COUNT,
      divisor: ZERO_DIVISORS.includes(place) ? 0 : 1,
      label: `Reading ${place}`,
    };
    if (place < INDEXED_COUNT) {
      return { ...row, position: place };
    }
    return place % 2 === 0 ? { ...row, position: null } : row;
  },
);

describe("filtered pages of external rows sorted by an index", () => {
  let schema: Schema<ErpTables>;

  function sorted(direction?: "asc" | "desc") {
    return schema.instance().table(READINGS).orderBy("position", direction);
  }

  function ofKind() {
    return sorted().filter((row) => row.key("kind").eq(KIND));
  }

  function quotient(row: ValueProxy<ErpRow>) {
    return row
      .key("position")
      .default(0)
      .cast<number>()
      .div(row.key("divisor").cast<number>());
  }

  before(async () => {
    await Native(() => r.db(CLIENT_DATABASE).tableCreate(READINGS));
    await Native((table) => table(READINGS).indexCreate("position"));
    await Native((table) => table(READINGS).indexWait());
    await Native((table) => table(READINGS).insert(readings));
    schema = await RegisterErp(
      {
        [READINGS]: {
          fields: {
            kind: "number",
            divisor: "number",
            label: "string",
            position: "number",
          },
          indexes: {},
        },
      },
      "erp-filtered-pages",
    );
  });

  after(() => Native(() => r.db(CLIENT_DATABASE).tableDrop(READINGS)));

  it("answer when a filter fails only on a row past the page", async () => {
    const rows = await sorted()
      .filter((row) => quotient(row).ge(0))
      .slice(0, PAGE)
      .run();
    expect(rows).to.have.length(PAGE);
  });

  it("answer when the second filter fails on the first matching row past the page", async () => {
    const rows = await ofKind()
      .filter((row) => quotient(row).ge(0))
      .slice(5, PAGE)
      .orderBy("label")
      .run();
    expect(rows).to.have.length(PAGE);
  });

  it("answer when a mapping fails on the first matching row past the page", async () => {
    const rows = await ofKind()
      .map((row) => ({ quotient: quotient(row) }))
      .slice(5, PAGE)
      .orderBy("quotient")
      .run();
    expect(rows).to.have.length(PAGE);
  });

  it("answer when only a row past the page reaches an invalid pattern", async () => {
    const rows = await sorted()
      .filter((row) => row.key("divisor").eq(1).or(row.key("label").match("[")))
      .slice(0, PAGE)
      .run();
    expect(rows).to.have.length(PAGE);
  });

  for (const direction of ["asc", "desc"] as const) {
    it(`hold the matching rows of the index, then those it lacks, sorted ${direction}`, async () => {
      const isMatch = ({ kind }: Reading) => kind < 40;
      const indexed = readings.slice(0, INDEXED_COUNT).filter(isMatch);
      const expected = [
        ...(direction === "asc" ? indexed : [...indexed].reverse()),
        ...readings
          .slice(INDEXED_COUNT)
          .filter(isMatch)
          .sort((left, right) => (left.id < right.id ? -1 : 1)),
      ].map(({ id }) => id);
      const matching = sorted(direction).filter((row) =>
        row.key("kind").lt(40),
      );
      const seam = indexed.length - 5;
      for (const [page, ids] of [
        [matching, expected],
        [matching.slice(seam, PAGE), expected.slice(seam, seam + PAGE)],
      ] as const) {
        const rows = await page.run();
        expect(rows.map((row) => row._id)).to.deep.equal(ids);
      }
    });
  }
});
