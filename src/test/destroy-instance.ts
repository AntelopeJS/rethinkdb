import assert from "node:assert/strict";
import { Schema } from "@antelopejs/interface-database/schema";

import { construct, destroy } from "../index";
import { SERVER } from "../test-external/fixture";

async function destroyInstance(schemaId?: string, instanceId?: string) {
  assert.ok(schemaId && instanceId, "Expected a schema id and an instance id");
  await construct({ connection: { ...SERVER, silent: true } });
  const notes = { fields: {}, indexes: {} };
  await new Schema(schemaId, { notes }).destroyInstance(instanceId).run();
  destroy();
}

void destroyInstance(...process.argv.slice(2));
