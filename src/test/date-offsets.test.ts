import assert from "node:assert/strict";
import { ValueProxy } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

const schema = new Schema<{ rows: { _id: string } }>("test-date-offsets", {
  rows: { fields: {}, indexes: {} },
});

const INSTANT = new Date("2026-01-01T00:10:00Z");

async function LocalTime(zone: string) {
  process.env.TZ = zone;
  const [time] = await schema
    .instance()
    .table("rows")
    .map(() => {
      const date = ValueProxy.constant(INSTANT);
      return { hours: date.hours(), minutes: date.minutes() };
    })
    .run();
  return time;
}

describe("A date sent from a zone a part of an hour from UTC", () => {
  const initial = process.env.TZ;

  before(async () => {
    await schema.instance().table("rows").insert({ _id: "1" }).run();
  });
  after(async () => {
    if (initial === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = initial;
    }
    await schema.instance().table("rows").delete().run();
  });

  it("keeps its local hour ahead of UTC, not the next one", async () => {
    assert.deepEqual(await LocalTime("Asia/Kolkata"), {
      hours: 5,
      minutes: 40,
    });
  });

  it("keeps its local hour behind UTC", async () => {
    assert.deepEqual(await LocalTime("America/St_Johns"), {
      hours: 20,
      minutes: 40,
    });
  });
});
