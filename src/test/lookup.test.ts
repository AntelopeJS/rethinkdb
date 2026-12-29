import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

const SCHEMA_ID = "lookup-keys";
const INSTANCE = "a";

interface Product {
  _id: string;
  name: string;
  releasedAt?: Date;
}

interface Bundle {
  _id: string;
  releasedAt: Date;
}

const schema = new Schema<{ products: Product; bundles: Bundle }>(SCHEMA_ID, {
  products: {
    fields: { name: "string", releasedAt: "date" },
    indexes: {},
  },
  bundles: {
    fields: { releasedAt: "date" },
    indexes: {},
  },
});

const RELEASED_AT = new Date("2026-01-02T03:04:05Z");

describe("lookup of a date key", () => {
  before(async () => {
    await schema.createInstance(INSTANCE).run();
    const db = schema.instance(INSTANCE);
    await db
      .table("products")
      .insert({ _id: "p1", name: "Atlas", releasedAt: RELEASED_AT })
      .run();
    await db
      .table("bundles")
      .insert({ _id: "b1", releasedAt: RELEASED_AT })
      .run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it("replaces a date with its document, instead of merging the document into the date", async () => {
    const db = schema.instance(INSTANCE);
    const [bundle] = await db
      .table("bundles")
      .lookup(db.table("products"), "releasedAt", "releasedAt")
      .run();
    assert.equal(bundle.releasedAt.name, "Atlas");
  });
});
