import { r } from "rethinkdb-ts";
import { expect } from "chai";
import type { Stream } from "@antelopejs/interface-database";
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
