import assert from "node:assert/strict";
import { r } from "rethinkdb-ts";
import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import type { SchemaDefinition } from "@antelopejs/interface-database";

import { GetOptions } from "../config";
import {
  ConnectDirect,
  ConnectPool,
  executeTermJson,
  SetDirectOptions,
} from "../connection";
import { InitializeSchemaDatabase } from "../implementations/database/initialize";
import { IsTextList } from "../implementations/database/utils";
import { SERVER } from "../test-external/fixture";

const SCHEMA_ID = "test-concurrent-tables";
const CONCURRENT_BOOTS = 4;
const ROUNDS = 5;
const ACCOUNT = { user: "test_config_only", password: "config-only" };
const DEFINITION: SchemaDefinition = {
  items: { fields: { status: "string" }, indexes: { status: {} } },
  labels: { fields: { tag: "string" }, indexes: {} },
};
const ONE_TABLE_PER_NAME = ["__instances__", "items", "labels"];

async function dropDatabase() {
  const databases: unknown = await executeTermJson([TermType.DB_LIST, []]);
  assert.ok(IsTextList(databases));
  if (databases.includes(SCHEMA_ID)) {
    await executeTermJson([TermType.DB_DROP, [SCHEMA_ID]]);
  }
}

async function tableConfigNames(): Promise<string[]> {
  const tableConfig: TermJson = [
    TermType.TABLE,
    [[TermType.DB, ["rethinkdb"]], "table_config"],
  ];
  const names: unknown = await executeTermJson([
    TermType.BRACKET,
    [[TermType.FILTER, [tableConfig, { db: SCHEMA_ID }]], "name"],
  ]);
  assert.ok(IsTextList(names));
  return names.sort();
}

async function withConfigOnlyAccount(run: () => Promise<void>) {
  const admin = await r.connect(SERVER);
  const users = r.db("rethinkdb").table("users");
  const pool = GetOptions().pool;
  assert.ok(pool);
  try {
    await users
      .insert({ id: ACCOUNT.user, password: ACCOUNT.password })
      .run(admin);
    await r
      .grant(ACCOUNT.user, { read: true, write: true, config: true })
      .run(admin);
    await ConnectDirect({ ...SERVER, ...ACCOUNT });
    await run();
  } finally {
    await ConnectPool(pool);
    SetDirectOptions(pool);
    await users.get(ACCOUNT.user).delete().run(admin);
    await admin.close();
  }
}

describe("the first boot of a schema", () => {
  beforeEach(dropDatabase);
  after(dropDatabase);

  it("creates one table per name when several boots start at once", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await dropDatabase();
      await Promise.all(
        Array.from({ length: CONCURRENT_BOOTS }, () =>
          InitializeSchemaDatabase(SCHEMA_ID, DEFINITION),
        ),
      );
      assert.deepEqual(await tableConfigNames(), ONE_TABLE_PER_NAME);
    }
  });

  it("creates the tables with an account that may not write table_config", async () => {
    await withConfigOnlyAccount(() =>
      InitializeSchemaDatabase(SCHEMA_ID, DEFINITION),
    );
    assert.deepEqual(await tableConfigNames(), ONE_TABLE_PER_NAME);
  });

  it("fails with the error of tableCreate on a name the server refuses", async () => {
    await assert.rejects(
      InitializeSchemaDatabase(SCHEMA_ID, {
        "bad name": { fields: {}, indexes: {} },
      }),
      /^ReqlLogicError: Table name `bad name` invalid[^]*\.tableCreate\(/,
    );
  });
});
