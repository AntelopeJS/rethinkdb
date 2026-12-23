import { r } from "rethinkdb-ts";
import { expect } from "chai";
import type { Schema } from "@antelopejs/interface-database/schema";

import { type ErpTables, Native, RegisterErp } from "./erp";
import { AdminConnection, CLIENT_DATABASE } from "./fixture";

const TABLE = "shipments";
const PRIMARY_KEY = "code";
const CARRIERS = ["air", "rail", "road"];
const SHIPMENT_COUNT = 900;
const LANE_EVERY = 10;
const PAGE_SIZE = 50;
const NOTE_LENGTH = 2000;
const SUITE_TIMEOUT_MS = 60_000;

let shipments: Schema<ErpTables>;

/** A row of the client's; one in `LANE_EVERY` holds `lane`, the field its index reads. */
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

/** The `_id` of the rows of every page, whose rows the client grows after each page. */
async function listEveryPage(field: string): Promise<string[]> {
  const listed: string[] = [];
  for (let offset = 0; offset < SHIPMENT_COUNT; offset += PAGE_SIZE) {
    const ids: string[] = await shipments
      .instance()
      .table(TABLE)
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
      const listed = await listEveryPage(field);
      expect(new Set(listed).size, "distinct rows listed").to.equal(
        SHIPMENT_COUNT,
      );
    });
  }
});
