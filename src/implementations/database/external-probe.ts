import { r } from "rethinkdb-ts";

import { ExternalDatabaseName } from "../../config";
import { IsList, IsNumber, IsObject, IsText, IsTextList } from "./utils";

/** One secondary index, with the fields its definition reads when it reads plain fields. */
export interface IndexFacts {
  name: string;
  fields: string[];
  multi: boolean;
}

/** How many sampled rows hold a top-level field with a value of one ReQL type. */
interface SampledType {
  field: string;
  type: string;
  count: number;
}

export interface TableFacts {
  name: string;
  primaryKey: string;
  estimatedRows: number;
  indexes: IndexFacts[];
  /** The `typeOf` of the primary index's first and last keys; absent for an empty table. */
  ends?: [string, string];
  /** Whether every sampled key is a uuid, which the server generates on insert. */
  uuidKeys: boolean;
  sample: SampledType[];
}

export interface IndexStatus {
  index: string;
  multi: boolean;
  query: string;
}

/** Whether `value` is an index's status as `Indexes` maps it: its name, multi flag and definition. */
export function IsIndexStatus(value: unknown): value is IndexStatus {
  return (
    IsObject(value) &&
    "index" in value &&
    IsText(value.index) &&
    "multi" in value &&
    typeof value.multi === "boolean" &&
    "query" in value &&
    IsText(value.query)
  );
}

/** The sampled rows with the same top-level fields of the same ReQL types: these pairs, and how many rows. */
interface SampledGroup {
  group: [field: string, type: string][];
  reduction: number;
}

/** Whether `value` is a field and its ReQL type. */
function IsFieldType(value: unknown): value is [field: string, type: string] {
  return IsTextList(value) && value.length === 2;
}

/** Whether `value` is one group of sampled rows: the fields and types they share, and their count. */
function IsSampledGroup(value: unknown): value is SampledGroup {
  return (
    IsObject(value) &&
    "group" in value &&
    IsList(value.group) &&
    value.group.every(IsFieldType) &&
    "reduction" in value &&
    IsNumber(value.reduction)
  );
}

/** Orders texts by code point, as the server does: the order of their UTF-8 bytes. */
function CompareTexts(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

/** How many rows hold each field with each type, over every group, sorted by field, then type. */
function CountTypes(groups: SampledGroup[]): SampledType[] {
  const fields = new Map<string, Map<string, number>>();
  for (const { group, reduction } of groups) {
    for (const [field, type] of group) {
      const types = fields.get(field) ?? new Map<string, number>();
      types.set(type, (types.get(type) ?? 0) + reduction);
      fields.set(field, types);
    }
  }
  return [...fields]
    .flatMap(([field, types]) =>
      [...types].map(([type, count]) => ({ field, type, count })),
    )
    .sort(
      (left, right) =>
        CompareTexts(left.field, right.field) ||
        CompareTexts(left.type, right.type),
    );
}

interface TableInfo {
  primary_key?: string;
  doc_count_estimates?: number[];
}

const DEFAULT_PRIMARY_KEY = "id";

const SAMPLE_SIZE = 1000;

/** The uuid shape the server generates, and a uuid-keyed table holds. */
const UUID_TEXT_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SINGLE_FIELD = /return \w+\.getField\("([^"]+)"\); \}/;
const COMPOUND_FIELDS =
  /return r\.expr\(\[(r\.row\("[^"]+"\)(?:,\s+r\.row\("[^"]+"\))+)\]\); \}/;
const ROW_FIELD = /r\.row\("([^"]+)"\)/g;

/**
 * The fields an index definition reads: one `getField`, or a list of several `r.row` fields, which
 * the server breaks into lines when it is long; none for any other function. An index over a list
 * of one field holds lists, not the field's values, so it serves no declared index.
 */
function IndexFields(query: string): string[] {
  const single = SINGLE_FIELD.exec(query);
  if (single) {
    return [single[1]];
  }
  const compound = COMPOUND_FIELDS.exec(query)?.[1];
  return compound
    ? [...compound.matchAll(ROW_FIELD)].map((match) => match[1])
    : [];
}

export function Table(name: string) {
  return r.db(ExternalDatabaseName()).table(name);
}

export async function TableNames(): Promise<string[]> {
  return r.db(ExternalDatabaseName()).tableList().run();
}

export async function Ends(
  name: string,
  primaryKey: string,
): Promise<[string, string] | undefined> {
  const [firsts, lasts]: unknown[] = await Promise.all(
    [primaryKey, r.desc(primaryKey)].map((index) =>
      Table(name)
        .orderBy({ index })
        .limit(1)
        .map((row) => row(primaryKey).typeOf())
        .run(),
    ),
  );
  const [first] = IsTextList(firsts) ? firsts : [];
  const [last] = IsTextList(lasts) ? lasts : [];
  return first && last ? [first, last] : undefined;
}

/**
 * The ReQL types of the top-level fields of the first rows, counted. The server groups the rows by
 * all their fields and types at once, which is faster than grouping each field of each row.
 */
async function SampleTypes(
  name: string,
  size = SAMPLE_SIZE,
): Promise<SampledType[]> {
  const groups: unknown = await Table(name)
    .limit(size)
    .map((row) => row.keys().map((key) => [key, row(key).typeOf()]))
    .group((fieldTypes) => fieldTypes)
    .count()
    .ungroup()
    .run();
  return IsList(groups) ? CountTypes(groups.filter(IsSampledGroup)) : [];
}

/** Whether the first keys of a table are all uuids, which the server generates on insert. */
export async function UuidKeys(
  name: string,
  primaryKey: string,
): Promise<boolean> {
  const keys: unknown = await Table(name).limit(SAMPLE_SIZE)(primaryKey).run();
  return (
    IsList(keys) &&
    keys.length > 0 &&
    keys.every((key) => UUID_TEXT_PATTERN.test(String(key)))
  );
}

/** A table's secondary indexes, with the fields each definition reads. */
export async function Indexes(name: string): Promise<IndexFacts[]> {
  const statuses: unknown = await Table(name)
    .indexStatus()
    .map((status) => ({
      index: status("index"),
      multi: status("multi"),
      query: status("query"),
    }))
    .run();
  return IsList(statuses)
    ? statuses.filter(IsIndexStatus).map((status) => ({
        name: status.index,
        fields: IndexFields(status.query),
        multi: status.multi,
      }))
    : [];
}

/**
 * Reads one table's facts, writing nothing. `listed` spares a listing per table: only a table it
 * lacks is looked for again, and fails, naming it, when the database still lacks it.
 */
export async function ProbeTable(
  path: string,
  name: string,
  listed: string[],
): Promise<TableFacts> {
  if (!listed.includes(name) && !(await TableNames()).includes(name)) {
    throw new Error(
      `Table '${path}' reads table ${name}, which database ${ExternalDatabaseName()} does not have`,
    );
  }
  const info: TableInfo = await Table(name).info().run();
  const primaryKey = info.primary_key ?? DEFAULT_PRIMARY_KEY;
  const [indexes, ends, uuidKeys, sample] = await Promise.all([
    Indexes(name),
    Ends(name, primaryKey),
    UuidKeys(name, primaryKey),
    SampleTypes(name),
  ]);
  return {
    name,
    primaryKey,
    estimatedRows: (info.doc_count_estimates ?? []).reduce(
      (sum, count) => sum + count,
      0,
    ),
    indexes,
    ends,
    uuidKeys,
    sample,
  };
}
