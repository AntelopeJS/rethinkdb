import assert from "node:assert";
import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import type {
  IndexDefinition,
  SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { Logger } from "../../utils/logger";
import { executeTermJson } from "../../connection";
import { IsWriteResult, validateWriteResult } from "../../write-result";
import { IsExternal } from "../../config";
import {
  type ExternalTable,
  RegisterExternalSchema,
} from "./external-registration";
import { InitializeSchemaDatabase, retryWithBackoff } from "./initialize";
import {
  assertNoUniqueIndexes,
  assertValidIndexNames,
  readsOwnField,
} from "./indexes";
import {
  INSTANCE_REGISTRY_FIELD,
  INSTANCE_REGISTRY_TABLE,
  IsList,
  IsObject,
  IsPrimaryKeyText,
  IsText,
  PRIMARY_KEY_FIELD,
  TENANT_ID_FIELD,
} from "./utils";

const existingSchemas: Record<string, { definition: SchemaDefinition }> = {};

const schemaReady = new Map<string, Promise<void>>();

const existingInstances = new Map<string, Set<string>>();

const externalTables = new Map<string, Record<string, ExternalTable>>();

async function registerExternal(schemaId: string, schema: SchemaDefinition) {
  const tables = await RegisterExternalSchema(schemaId, schema);
  externalTables.set(schemaId, tables);
}

/** The table an external schema's table reads, as its registration described it. */
export function GetExternalTable(
  schemaId: string,
  tableId: string,
): ExternalTable {
  const tables = externalTables.get(schemaId);
  const table =
    tables && Object.hasOwn(tables, tableId) ? tables[tableId] : undefined;
  assert(table, `Table '${schemaId}.${tableId}' is not registered`);
  return table;
}

/** The primary key of the database's table `tableName`: `_id`, or the external table's own. */
export function PrimaryKeyOf(tableName: string): string {
  const tables = [...externalTables.values()].flatMap((schema) =>
    Object.values(schema),
  );
  return (
    tables.find(({ table }) => table === tableName)?.primaryKey ??
    PRIMARY_KEY_FIELD
  );
}

export const Schemas = {
  /**
   * Registers a schema and never rejects, since the consumer's `Schema` constructor drops the
   * promise: its gate keeps a failure, so every query on the schema rethrows the message
   * registration failed with, and the failure is logged once.
   */
  async register(schemaId: string, schema: SchemaDefinition) {
    existingSchemas[schemaId] = { definition: schema };
    const ready = IsExternal()
      ? registerExternal(schemaId, schema)
      : initializeSchema(schemaId, schema);
    schemaReady.set(schemaId, ready);
    await ready.catch((error: unknown) => {
      Logger.Error(`Schema '${schemaId}' failed to register:`, error);
    });
  },
  unregister(schemaId: string) {
    externalTables.delete(schemaId);
    delete existingSchemas[schemaId];
    schemaReady.delete(schemaId);
    existingInstances.delete(schemaId);
  },
};

async function initializeSchema(schemaId: string, schema: SchemaDefinition) {
  assertValidIndexNames(schema);
  assertNoUniqueIndexes(schemaId, schema);
  await retryWithBackoff(async () => {
    await InitializeSchemaDatabase(schemaId, schema);
    existingInstances.set(schemaId, await readInstances(schemaId));
  });
}

function registryOf(schemaId: string): TermJson {
  return [TermType.TABLE, [[TermType.DB, [schemaId]], INSTANCE_REGISTRY_TABLE]];
}

/** The instances the registry of the schema records, those another process created included. */
async function readInstances(schemaId: string): Promise<Set<string>> {
  const rows: unknown = await executeTermJson(registryOf(schemaId));
  const set = new Set<string>();
  for (const row of IsList(rows) ? rows : []) {
    if (IsObject(row) && "instance_id" in row && IsText(row.instance_id)) {
      set.add(row.instance_id);
    }
  }
  return set;
}

export function WaitForSchemaReady(schemaId: string): Promise<void> {
  return schemaReady.get(schemaId) ?? Promise.resolve();
}

export function GetSchema(schemaId: string) {
  assert(Object.prototype.hasOwnProperty.call(existingSchemas, schemaId));
  return existingSchemas[schemaId].definition;
}

export function GetTable(schemaId: string, tableId: string) {
  const schema = GetSchema(schemaId);
  assert(Object.hasOwn(schema, tableId));
  return schema[tableId];
}

export function FindIndex(
  schemaId: string,
  tableId: string,
  indexId: string,
): IndexDefinition | undefined {
  const table = GetTable(schemaId, tableId);
  return Object.hasOwn(table.indexes, indexId)
    ? table.indexes[indexId]
    : undefined;
}

/**
 * Whether the keys of `name`, the primary key or a declared index, are the values of the field
 * `name`, one per document that has it. False on a table the schema does not declare.
 */
export function IndexesOwnField(
  schemaId: string,
  tableName: string,
  name: string,
): boolean {
  const isDeclared =
    Object.hasOwn(existingSchemas, schemaId) &&
    Object.hasOwn(GetSchema(schemaId), tableName);
  if (!isDeclared) {
    return false;
  }
  const definition = FindIndex(schemaId, tableName, name);
  return definition
    ? !definition.multi && readsOwnField(name, definition)
    : name === PRIMARY_KEY_FIELD;
}

const ALWAYS_INDEXED_FIELDS = new Set([PRIMARY_KEY_FIELD, TENANT_ID_FIELD]);

/** Whether `indexName` is served by a native index across every instance of the table. */
export function HasCrossInstanceIndex(
  schemaId: string,
  tableName: string,
  indexName: string,
): boolean {
  return (
    ALWAYS_INDEXED_FIELDS.has(indexName) ||
    FindIndex(schemaId, tableName, indexName)?.crossInstance === true
  );
}

export function GetIndex(
  schemaId: string,
  tableId: string,
  indexId: string,
  onlyIndex?: boolean,
) {
  const table = GetTable(schemaId, tableId);
  if (Object.hasOwn(table.indexes, indexId)) {
    return table.indexes[indexId];
  }
  assert(!onlyIndex);
  return { fields: [indexId] };
}

/** The default instance (`""`) needs no `createInstance`; a named instance does. */
export function IsValidInstance(schemaId: string, instanceId: string): boolean {
  return (
    instanceId === "" ||
    (existingInstances.get(schemaId)?.has(instanceId) ?? false)
  );
}

/** A named instance that its schema's registry does not hold. */
export class UnknownInstanceError extends Error {
  public constructor(schemaId: string, instanceId: string) {
    super(
      `Instance '${instanceId}' of schema '${schemaId}' does not exist; call createInstance first`,
    );
  }
}

/**
 * What a write runs on: `rows`, a term, in the instance `tenantId` of the schema, or across all of
 * them without one.
 */
export interface WriteTarget {
  rows: TermJson;
  schemaId: string;
  tenantId?: string;
}

/**
 * Runs `write`, a term that never answers null, and throws when it reports row errors. A write in a
 * named instance reads the registry in the same request, and is refused once another process
 * destroyed the instance: this process then forgets it.
 */
export async function ExecuteWrite(
  { schemaId, tenantId }: WriteTarget,
  write: TermJson,
): Promise<any> {
  if (!tenantId) {
    return executeTermJson(write);
  }
  const registered: TermJson = [TermType.GET, [registryOf(schemaId), tenantId]];
  const answer: unknown = await executeTermJson([
    TermType.BRANCH,
    [[TermType.EQ, [registered, null]], null, write],
  ]);
  if (answer === null) {
    existingInstances.get(schemaId)?.delete(tenantId);
    throw new UnknownInstanceError(schemaId, tenantId);
  }
  validateWriteResult(write, IsWriteResult(answer) ? answer : undefined);
  return answer;
}

/** Learns the instance `instanceId` from the registry when another process created it. */
export async function LearnInstance(schemaId: string, instanceId: string) {
  if (IsValidInstance(schemaId, instanceId) || !IsPrimaryKeyText(instanceId)) {
    return;
  }
  const row: unknown = await executeTermJson([
    TermType.GET,
    [registryOf(schemaId), instanceId],
  ]);
  if (IsObject(row) && "instance_id" in row && row.instance_id === instanceId) {
    existingInstances.get(schemaId)?.add(instanceId);
  }
}

/** Throws unless `instanceId` is a string or undefined, whatever a JavaScript caller passed. */
function assertInstanceIdText<Value>(
  instanceId: Value,
): asserts instanceId is Value & (string | undefined) {
  if (instanceId !== undefined && typeof instanceId !== "string") {
    throw new TypeError(
      `Instance id must be a string, got ${instanceId === null ? "null" : typeof instanceId}`,
    );
  }
}

export async function CreateInstance(
  schemaId: string,
  instanceId: string | undefined,
): Promise<string> {
  assertInstanceIdText(instanceId);
  await WaitForSchemaReady(schemaId);
  const id = instanceId ?? "";
  await executeTermJson([
    TermType.INSERT,
    [registryOf(schemaId), { _id: id, [INSTANCE_REGISTRY_FIELD]: id }],
    { conflict: "replace" },
  ]);
  let instances = existingInstances.get(schemaId);
  if (!instances) {
    instances = new Set<string>();
    existingInstances.set(schemaId, instances);
  }
  instances.add(id);
  return id;
}

/**
 * Deletes the rows of the instance, then its registry row, from which on every process refuses its
 * writes, then the rows written in between.
 */
export async function DestroyInstance(
  schemaId: string,
  instanceId: string | undefined,
): Promise<void> {
  assertInstanceIdText(instanceId);
  await WaitForSchemaReady(schemaId);
  const id = instanceId ?? "";
  const schema = GetSchema(schemaId);
  const db: TermJson = [TermType.DB, [schemaId]];

  const deleteRows = () =>
    Promise.all(
      Object.keys(schema).map((tableName) =>
        deleteInstanceRows(db, tableName, id),
      ),
    );

  await deleteRows();
  await executeTermJson([
    TermType.DELETE,
    [[TermType.GET, [registryOf(schemaId), id]]],
  ]);
  await deleteRows();

  existingInstances.get(schemaId)?.delete(id);
}

async function deleteInstanceRows(
  db: TermJson,
  tableName: string,
  instanceId: string,
) {
  const table: TermJson = [TermType.TABLE, [db, tableName]];
  const matching: TermJson = [
    TermType.GET_ALL,
    [table, instanceId],
    { index: TENANT_ID_FIELD },
  ];
  await executeTermJson([TermType.DELETE, [matching]]);
}

export async function ListInstances(schemaId: string): Promise<string[]> {
  await WaitForSchemaReady(schemaId);
  return [...(await readInstances(schemaId))].filter((id) => id !== "");
}
