import { r } from "rethinkdb-ts";
import { expect } from "chai";
import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import type { Stream, ValueProxy } from "@antelopejs/interface-database";
import type { Schema } from "@antelopejs/interface-database/schema";

import { executeTermJson } from "../connection";
import { SelectionQuery } from "../implementations/database/selection";
import { IsList, IsTermJson } from "../implementations/database/utils";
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

async function createTable(name: string, primaryKey: string, rows: object[]) {
  const connection = await AdminConnection();
  const db = r.db(CLIENT_DATABASE);
  try {
    await db.tableCreate(name, { primaryKey }).run(connection);
    await db.table(name).indexCreate("lane").run(connection);
    await db.table(name).indexWait().run(connection);
    await db.table(name).insert(rows).run(connection);
  } finally {
    await connection.close();
  }
}

async function dropTable(name: string) {
  const connection = await AdminConnection();
  try {
    await r.db(CLIENT_DATABASE).tableDrop(name).run(connection);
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
    await createTable(
      TABLE,
      PRIMARY_KEY,
      Array.from({ length: SHIPMENT_COUNT }, (_, position) =>
        shipment(position),
      ),
    );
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
  afterEach(() => dropTable(TABLE));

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

  it("are counted without the sort no index serves, unlike a sort that reads a field of a text to count the rows", async () => {
    const sorted = shipments.instance().table(TABLE).orderBy("note.fr");
    expect(await sorted.count().run()).to.equal(SHIPMENT_COUNT);
    const byAir = sorted.filter((row) => row.key("carrier").eq("air"));
    expect(await byAir.count().run()).to.equal(
      SHIPMENT_COUNT / CARRIERS.length,
    );
  });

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

  it("are counted with a row whose value no index holds, unlike a count of the rows the index sorts", async () => {
    const row = {
      id: "reading-object",
      kind: KIND,
      divisor: 1,
      label: "Reading of an object",
      position: { at: 1 },
    };
    await Native((table) => table(READINGS).insert(row));
    try {
      expect(await sorted().count().run()).to.equal(readings.length + 1);
      const stored = readings.filter(({ kind }) => kind === KIND);
      expect(await ofKind().count().run()).to.equal(stored.length + 1);
    } finally {
      await Native((table) => table(READINGS).get(row.id).delete());
    }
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

const PARCELS = "parcels";
const PARCEL_COUNT = 900;
const HOURS = 10;
const ODD_WEIGHTS = [null, undefined, "7", true];
const DIRECTIONS = ["asc", "desc"] as const;

type Direction = (typeof DIRECTIONS)[number];

interface Parcel {
  id: string;
  carrier: string;
  lane: string | null;
  /** The weight the row reads as, and what the table stores in its place when that is null. */
  weight: number | null;
  oddWeight: string | boolean | null | undefined;
  /** The text of a date the table stores as a date in the time zone it names. */
  sent: string | null;
}

const parcels = Array.from({ length: PARCEL_COUNT }, (_, position): Parcel => {
  const hour = `2025-01-01T0${position % HOURS}:00:00`;
  return {
    id: `parcel-${(position * 7) % PARCEL_COUNT}`,
    carrier: CARRIERS[position % CARRIERS.length],
    lane: position % 4 ? "north" : null,
    weight: position % 2 ? (position % 50) - 20.5 : null,
    oddWeight: ODD_WEIGHTS[(position / 2) % ODD_WEIGHTS.length],
    sent: [null, `${hour}+09:00`, `${hour}-05:00`][position % 3],
  };
});

function storedParcel({ weight, oddWeight, sent, ...row }: Parcel) {
  const sentAt = sent === null ? null : r.ISO8601(sent);
  const stored = { ...row, sent: sentAt, undeclared: "stored" };
  const storedWeight = weight ?? oddWeight;
  return storedWeight === undefined
    ? stored
    : { ...stored, weight: storedWeight };
}

function sentAtOf({ sent }: Parcel): number | null {
  return sent === null ? null : Date.parse(sent);
}

function weightOf({ weight }: Parcel): number | null {
  return weight;
}

function compare(
  left: number | string | null,
  right: number | string | null,
): number {
  if (left === right) {
    return 0;
  }
  return left === null || (right !== null && left < right) ? -1 : 1;
}

/** The ids of `rows` sorted here by `valueOf`, null first, rows that share a value by ascending id. */
function sortedIds(
  rows: Parcel[],
  valueOf: (row: Parcel) => number | string | null,
  direction: Direction,
): string[] {
  const sign = direction === "asc" ? 1 : -1;
  return rows
    .slice()
    .sort(
      (left, right) =>
        sign * compare(valueOf(left), valueOf(right)) ||
        compare(left.id, right.id),
    )
    .map((row) => row.id);
}

function termOf(read: Stream<ErpRow>): TermJson {
  return SelectionQuery.decode(
    read.build(),
    SelectionQuery.newContext(),
  ).buildTerm();
}

/** `term` as a server runs it whose `distinct` answers the elements in the order it reads them. */
function DistinctInReadOrder(term: TermJson): TermJson {
  if (!IsList(term)) {
    return term;
  }
  const [type, args, ...options] = term;
  if (!IsList(args) || !args.every(IsTermJson)) {
    return term;
  }
  const read = args.map((arg) => DistinctInReadOrder(arg));
  return type === TermType.DISTINCT
    ? [TermType.COERCE_TO, [...read, "array"]]
    : [type, read, ...options];
}

describe("pages of an external table sorted on a field no index holds", () => {
  let schema: Schema<ErpTables>;

  before(async () => {
    await createTable(PARCELS, "id", parcels.map(storedParcel));
    schema = await RegisterErp(
      {
        [PARCELS]: {
          fields: {
            _id: "string",
            carrier: "string",
            weight: "number",
            sent: "date",
          },
          indexes: {},
        },
      },
      "erp-parcels",
    );
  });
  after(() => dropTable(PARCELS));

  function Parcels() {
    return schema.instance().table(PARCELS);
  }

  async function listEveryPage(
    read: Stream<ErpRow>,
    field: string,
    direction: Direction,
  ): Promise<ErpRow[]> {
    const listed: ErpRow[] = [];
    for (let offset = 0; offset < PARCEL_COUNT; offset += PAGE_SIZE) {
      const page = read.orderBy(field, direction).slice(offset, PAGE_SIZE);
      listed.push(...(await page.run()));
    }
    return listed;
  }

  for (const direction of DIRECTIONS) {
    it(`hold the rows of an index read that share the value by ascending _id, ${direction}, not in the order of an array or of the end of the list`, async () => {
      const listed = await listEveryPage(
        Parcels().getAll("north", "lane"),
        "carrier",
        direction,
      );
      const north = parcels.filter((row) => row.lane === "north");
      expect(listed.map((row) => row._id)).to.deep.equal(
        sortedIds(north, (row) => row.carrier, direction),
      );
    });

    it(`sort a null, a missing value and one of another type as the null they read as, ${direction}, not as the stored value`, async () => {
      const listed = await listEveryPage(Parcels(), "weight", direction);
      const weights = new Map(parcels.map((row) => [row.id, row.weight]));
      expect(listed.map((row) => [row._id, row.weight])).to.deep.equal(
        sortedIds(parcels, weightOf, direction).map((id) => [
          id,
          weights.get(id),
        ]),
      );
    });

    it(`sort dates of two time zones by instant, ${direction}, and keep the rows without one, not by text or without those rows`, async () => {
      const listed = await listEveryPage(Parcels(), "sent", direction);
      expect(listed.map((row) => row._id)).to.deep.equal(
        sortedIds(parcels, sentAtOf, direction),
      );
    });

    it(`answer the rows left at the end, ${direction}, and none past it, not rows counted from the other end`, async () => {
      const sorted = Parcels().orderBy("weight", direction);
      const last = await sorted.slice(PARCEL_COUNT - 2, PAGE_SIZE).run();
      expect(last.map((row) => row._id)).to.deep.equal(
        sortedIds(parcels, weightOf, direction).slice(-2),
      );
      for (const offset of [PARCEL_COUNT, PARCEL_COUNT + 1]) {
        expect(await sorted.slice(offset, PAGE_SIZE).run()).to.deep.equal([]);
      }
    });
  }

  it("hold the rows orderBy sorts first on a server whose distinct keeps the order it reads, not the first rows read", async () => {
    for (const direction of DIRECTIONS) {
      const page = Parcels().orderBy("weight", direction).slice(0, PAGE_SIZE);
      const onThatServer = DistinctInReadOrder(termOf(page));
      expect(onThatServer).to.not.deep.equal(termOf(page));
      expect(await executeTermJson(onThatServer)).to.deep.equal(
        await page.run(),
      );
    }
  });

  it("answer the declared fields of a row, not the stored row", async () => {
    const [row] = await Parcels().orderBy("carrier").slice(0, 1).run();
    expect(row).to.have.all.keys("_id", "carrier", "weight", "sent");
  });

  it("refuse a count past the largest limit of the server, as a page sorted on an index does, and do not answer it", async () => {
    for (const field of ["_id", "weight"]) {
      const refusal = await Parcels()
        .orderBy(field)
        .slice(0, 2 ** 31)
        .run()
        .then(
          (rows) => `answered ${rows.length} rows`,
          (error: unknown) => String(error),
        );
      expect(refusal).to.contain("Integer too large");
    }
  });

  it("build the declared form of their own rows only, not of each row the sort reads", () => {
    for (const direction of DIRECTIONS) {
      const term = termOf(
        Parcels().orderBy("weight", direction).slice(0, PAGE_SIZE),
      );
      const declaredRow = '"carrier":';
      expect(term).to.have.property("0", TermType.MAP);
      expect(JSON.stringify(term)).to.contain(declaredRow);
      expect(term)
        .to.have.nested.property("[1][0]")
        .that.satisfies(
          (rows: TermJson) => !JSON.stringify(rows).includes(declaredRow),
        );
    }
  });
});
