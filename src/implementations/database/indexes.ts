import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import type {
  IndexDefinition,
  SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { Logger } from "../../utils/logger";
import {
  allocateArgNumber,
  GetAllKeys,
  IsList,
  IsListTerm,
  LookupKeys,
  ReadPath,
  TENANT_ID_FIELD,
} from "./utils";

const INSTANCE_INDEX_SUFFIX = "__i";
/** Suffix of the index schema initialization builds beside a stale one before swapping it in. */
export const REBUILD_INDEX_SUFFIX = "__rebuild";
const RESERVED_INDEX_SUFFIXES = [INSTANCE_INDEX_SUFFIX, REBUILD_INDEX_SUFFIX];
const ARRAY_TYPE_NAME = "ARRAY";
const TEXT_TYPE_NAME = "STRING";
const PLAIN_TYPE_NAMES = ["NUMBER", "BOOL", "PTYPE<TIME>"];
const SORTED_TYPE_NAMES = ["NUMBER", "PTYPE<TIME>", TEXT_TYPE_NAME];
/** Seconds before any time a document holds. */
const EARLIEST_EPOCH = -1e300;
/** Text every primary key read accepts: no NUL and at most 126 bytes, a character taking up to 4. */
const PRIMARY_KEY_TEXT = "^(?:[\\x01-\\x7f]{0,126}|[^\\x00]{0,31})$";

type TermBuilder = (value: TermJson) => TermJson;

/** A physical index a table needs: its name, the function it indexes by, and whether that function returns one key per element. */
export interface IndexCreation {
  name: string;
  fn: TermJson;
  multi: boolean;
}

interface IndexedLookup {
  index?: string;
  key: TermBuilder;
}

export interface IndexedRead {
  lookup: (source: TermJson, target: IndexedLookup) => TermJson;
  matches: TermBuilder;
}

export interface DeclaredIndex {
  schemaId: string;
  tableName: string;
  indexName: string;
  definition: IndexDefinition;
}

export interface IndexedReadTarget extends DeclaredIndex {
  table: TermJson;
  source: TermJson;
  tenantId?: string;
}

export interface InstanceScope {
  table: TermJson;
  tenantId: string;
}

/** A sort of every row of one instance by `field`, the one field its declared index reads. */
interface InstanceSort extends InstanceScope {
  indexName: string;
  definition: IndexDefinition;
  field: string;
  isDescending: boolean;
}

const warnedIndexes = new Map<string, Map<string, Set<string>>>();

function instanceIndexName(indexName: string): string {
  return `${indexName}${INSTANCE_INDEX_SUFFIX}`;
}

function buildFunction(body: TermBuilder): TermJson {
  const argId = allocateArgNumber();
  return [
    TermType.FUNC,
    [[TermType.MAKE_ARRAY, [argId]], body([TermType.VAR, [argId]])],
  ];
}

/** Whether an index reads a tuple of fields, so its keys are lists; an index of one field reads that field's value. */
export function isCompound(definition: IndexDefinition): boolean {
  return (definition.fields?.length ?? 0) > 1;
}

export function indexOptions(index?: string) {
  return index ? { index } : {};
}

function indexedFields(
  indexName: string,
  definition: IndexDefinition,
): string[] {
  const fields = definition.fields ?? [];
  return fields.length > 0 ? fields : [indexName];
}

function buildIndexValue(
  row: TermJson,
  indexName: string,
  definition: IndexDefinition,
): TermJson {
  const values = indexedFields(indexName, definition).map((field) =>
    ReadPath(row, field),
  );
  return isCompound(definition) ? [TermType.MAKE_ARRAY, values] : values[0];
}

/** The `hasFields` argument that requires `path`, nested one object per dot. */
export function requiredPath(path: string): TermJson {
  return path
    .split(".")
    .reduceRight<TermJson>((inner, key) => ({ [key]: inner }), true);
}

/**
 * What `group` groups a row by: the field the index `name` reads, or `name` itself when it is no
 * index; for an index of several fields, an object of them. A field the row lacks counts as null.
 */
export function buildGroupKey(
  name: string,
  definition: IndexDefinition,
): TermJson {
  const fields = indexedFields(name, definition);
  if (!isCompound(definition)) {
    return buildFunction((row) => ReadPath(row, fields[0]));
  }
  return buildFunction((row) =>
    Object.fromEntries(
      fields.map((field): [string, TermJson] => [
        field,
        [TermType.DEFAULT, [ReadPath(row, field), null]],
      ]),
    ),
  );
}

function buildIndexEntries(value: TermJson): TermJson {
  const isArray: TermJson = [
    TermType.EQ,
    [[TermType.TYPE_OF, [value]], ARRAY_TYPE_NAME],
  ];
  return [TermType.BRANCH, [isArray, value, [TermType.MAKE_ARRAY, [value]]]];
}

/**
 * The key a scoped index holds: the instance, then the indexed value. An index
 * that is not `multi` and declares `fields` prepends the instance to the list
 * of field values, the function v1.8 stored, so upgrading does not rebuild it.
 */
function buildInstanceKey(
  tenantId: TermJson,
  definition: IndexDefinition,
  value: TermJson,
): TermJson {
  if (definition.multi || (definition.fields?.length ?? 0) === 0) {
    return [TermType.MAKE_ARRAY, [tenantId, value]];
  }
  const fieldValues: TermJson = isCompound(definition)
    ? value
    : [TermType.MAKE_ARRAY, [value]];
  return [TermType.PREPEND, [fieldValues, tenantId]];
}

function buildInstanceIndexFunction(
  indexName: string,
  definition: IndexDefinition,
): TermJson {
  return buildFunction((row) => {
    const tenantId = ReadPath(row, TENANT_ID_FIELD);
    const value = buildIndexValue(row, indexName, definition);
    if (!definition.multi) {
      return buildInstanceKey(tenantId, definition, value);
    }
    const toKey = buildFunction((entry) =>
      buildInstanceKey(tenantId, definition, entry),
    );
    return [TermType.MAP, [buildIndexEntries(value), toKey]];
  });
}

/** The function RethinkDB stores for an index created from a name alone: the top-level field of that name. */
function buildOwnFieldFunction(field: string): TermJson {
  return buildFunction((row) => [TermType.GET_FIELD, [row, field]]);
}

/** Whether an index reads exactly the top-level field it is named after. */
export function readsOwnField(
  indexName: string,
  definition: IndexDefinition,
): boolean {
  const fields = indexedFields(indexName, definition);
  return (
    fields.length === 1 && fields[0] === indexName && !indexName.includes(".")
  );
}

function buildGlobalIndexFunction(
  indexName: string,
  definition: IndexDefinition,
): TermJson {
  if (readsOwnField(indexName, definition)) {
    return buildOwnFieldFunction(indexName);
  }
  return buildFunction((row) => buildIndexValue(row, indexName, definition));
}

/**
 * Rejects declared index names that would collide with the generated
 * `<name>__i` indexes or with the `<name>__rebuild` index a rebuild swaps in.
 */
export function assertValidIndexNames(schema: SchemaDefinition) {
  for (const [tableName, table] of Object.entries(schema)) {
    for (const suffix of RESERVED_INDEX_SUFFIXES) {
      const reserved = Object.keys(table.indexes).find((indexName) =>
        indexName.endsWith(suffix),
      );
      if (reserved !== undefined) {
        throw new Error(
          `Index '${reserved}' of table '${tableName}' ends with the reserved suffix '${suffix}'; rename it`,
        );
      }
    }
  }
}

/**
 * Rejects secondary indexes declared with `unique: true`: RethinkDB only
 * enforces uniqueness on the primary key, and emulating it with a read before
 * each write would race, so the declaration fails instead of being dropped.
 */
export function assertNoUniqueIndexes(
  schemaId: string,
  schema: SchemaDefinition,
) {
  for (const [tableName, table] of Object.entries(schema)) {
    const unique = Object.keys(table.indexes).find(
      (indexName) => table.indexes[indexName].unique,
    );
    if (unique !== undefined) {
      throw new Error(
        `Index '${unique}' of table '${schemaId}.${tableName}' is declared unique: true, but RethinkDB cannot enforce unique secondary indexes; remove the option or use the primary key`,
      );
    }
  }
}

/**
 * Lists every physical index a table needs: `<name>__i` (led by the instance
 * field) for each declared index, `<name>` for cross-instance indexes, and the
 * instance field index itself.
 */
export function buildIndexCreations(
  indexes: Record<string, IndexDefinition>,
): IndexCreation[] {
  const declared = Object.entries(indexes).flatMap(
    ([indexName, definition]): IndexCreation[] => {
      const multi = definition.multi === true;
      const instance: IndexCreation = {
        name: instanceIndexName(indexName),
        fn: buildInstanceIndexFunction(indexName, definition),
        multi,
      };
      if (!definition.crossInstance) {
        return [instance];
      }
      const global: IndexCreation = {
        name: indexName,
        fn: buildGlobalIndexFunction(indexName, definition),
        multi,
      };
      return [instance, global];
    },
  );
  const tenantIndex: IndexCreation = {
    name: TENANT_ID_FIELD,
    fn: buildOwnFieldFunction(TENANT_ID_FIELD),
    multi: false,
  };
  return [...declared, tenantIndex];
}

export function buildInstanceScope(
  table: TermJson,
  tenantId: string,
): TermJson {
  return [TermType.GET_ALL, [table, tenantId], { index: TENANT_ID_FIELD }];
}

/** The one top-level field an index reads, one entry per document; undefined for any other index. */
export function sortedField(
  indexName: string,
  definition: IndexDefinition,
): string | undefined {
  const [field, ...others] = indexedFields(indexName, definition);
  const isOneField = others.length === 0 && !field.includes(".");
  return isOneField && !definition.multi ? field : undefined;
}

export function buildIndexedOrderBy(
  rows: TermJson,
  index: string,
  isDescending: boolean,
): TermJson {
  const order: TermJson = isDescending ? [TermType.DESC, [index]] : index;
  return [TermType.ORDER_BY, [rows], { index: order }];
}

/** Every row of one instance in `_id` order. */
export function buildInstanceInKeyOrder(
  { table, tenantId }: InstanceScope,
  isDescending: boolean,
): TermJson {
  const rows: TermJson = [
    TermType.BETWEEN,
    [table, tenantId, tenantId],
    { index: TENANT_ID_FIELD, right_bound: "closed" },
  ];
  return buildIndexedOrderBy(rows, TENANT_ID_FIELD, isDescending);
}

/**
 * The first `end` rows of `sort`, as an array, read from the `<name>__i` index instead of sorting
 * the instance. The index holds every number, time and text, but not every other value: one scan
 * finds the rows that hold another value or lack the field, and they are sorted in memory, before
 * and after the ranges of the index as the server orders types. Tied rows come in `_id` order,
 * descending when the sort is, as in a sort of `buildInstanceInKeyOrder`: the scan reads in that
 * order and the server's sort is stable. The `skip` of no row keeps that order, since the server
 * gathers a stream it turns straight into an array in any order. No term reads a field a row lacks,
 * even to default it: the server takes about 10 µs to fail each such read.
 */
export function buildSortedPage(sort: InstanceSort, end: number): TermJson {
  const { table, tenantId, indexName, definition, field, isDescending } = sort;
  const index = instanceIndexName(indexName);
  const hasField = (row: TermJson): TermJson => [
    TermType.CONTAINS,
    [[TermType.KEYS, [row]], field],
  ];
  const range = (low: TermJson, high: TermJson): TermJson => {
    const bounds = [low, high].map((value) =>
      buildInstanceKey(tenantId, definition, value),
    );
    const rows: TermJson = [
      TermType.BETWEEN,
      [table, ...bounds],
      { index, right_bound: "closed" },
    ];
    return buildIndexedOrderBy(rows, index, isDescending);
  };
  const isLeftOver = buildFunction((row) => [
    TermType.NOT,
    [
      [
        TermType.AND,
        [
          hasField(row),
          [
            TermType.CONTAINS,
            [
              [TermType.MAKE_ARRAY, SORTED_TYPE_NAMES],
              [TermType.TYPE_OF, [ReadPath(row, field)]],
            ],
          ],
        ],
      ],
    ],
  ]);
  const scanned: TermJson = [
    TermType.FILTER,
    [buildInstanceInKeyOrder(sort, isDescending), isLeftOver],
  ];
  const leftOver: TermJson = [
    TermType.COERCE_TO,
    [[TermType.SKIP, [scanned, 0]], "array"],
  ];
  const direction = isDescending ? TermType.DESC : TermType.ASC;
  const sorted = buildFunction((rows) => {
    const where = (matches: TermBuilder): TermJson => [
      TermType.FILTER,
      [rows, buildFunction(matches)],
    ];
    const inMemory = (comparison: number): TermJson => [
      TermType.ORDER_BY,
      [
        where((row) => [
          TermType.AND,
          [hasField(row), [comparison, [ReadPath(row, field), null]]],
        ]),
        [direction, [field]],
      ],
    ];
    const parts = [
      where((row) => [TermType.NOT, [hasField(row)]]),
      inMemory(TermType.LE),
      range(-Number.MAX_VALUE, Number.MAX_VALUE),
      inMemory(TermType.GT),
      range([TermType.EPOCH_TIME, [EARLIEST_EPOCH]], [TermType.MAXVAL]),
    ];
    return [
      TermType.UNION,
      isDescending ? parts.reverse() : parts,
      { interleave: false },
    ];
  });
  const rows: TermJson = [TermType.FUNCALL, [sorted, leftOver]];
  return [TermType.COERCE_TO, [[TermType.LIMIT, [rows, end]], "array"]];
}

function warnedIndexNames(schemaId: string, tableName: string): Set<string> {
  const tables = warnedIndexes.get(schemaId) ?? new Map<string, Set<string>>();
  warnedIndexes.set(schemaId, tables);
  const indexNames = tables.get(tableName) ?? new Set<string>();
  tables.set(tableName, indexNames);
  return indexNames;
}

export function warnUnindexedCrossInstance(index: DeclaredIndex) {
  const indexNames = warnedIndexNames(index.schemaId, index.tableName);
  if (indexNames.has(index.indexName)) {
    return;
  }
  indexNames.add(index.indexName);
  Logger.Warn(
    `CROSS_INSTANCE query on index '${index.indexName}' of table '${index.schemaId}.${index.tableName}' runs without an index; declare the index with crossInstance: true to make it fast`,
  );
}

function buildIndexMatch(
  row: TermJson,
  index: DeclaredIndex,
  matches: TermBuilder,
): TermJson {
  const value = buildIndexValue(row, index.indexName, index.definition);
  if (!index.definition.multi) {
    return matches(value);
  }
  return [
    TermType.CONTAINS,
    [buildIndexEntries(value), buildFunction(matches)],
  ];
}

/** Builds a filter predicate matching the entries a declared index would hold. */
export function buildIndexPredicate(
  index: DeclaredIndex,
  matches: TermBuilder,
): TermJson {
  return buildFunction((row) => buildIndexMatch(row, index, matches));
}

/**
 * Streams the values a declared index would hold for each document, skipping
 * documents missing an indexed field and null entries, as the index does.
 */
export function buildIndexScanValues(
  source: TermJson,
  index: DeclaredIndex,
): TermJson {
  warnUnindexedCrossInstance(index);
  const { indexName, definition } = index;
  const indexed: TermJson = [
    TermType.HAS_FIELDS,
    [source, ...indexedFields(indexName, definition).map(requiredPath)],
  ];
  const readValue = (row: TermJson) =>
    buildIndexValue(row, indexName, definition);
  if (!definition.multi) {
    return [TermType.MAP, [indexed, buildFunction(readValue)]];
  }
  const entries: TermJson = [
    TermType.CONCAT_MAP,
    [indexed, buildFunction((row) => buildIndexEntries(readValue(row)))],
  ];
  const isPresent = buildFunction((entry) => [TermType.NE, [entry, null]]);
  return [TermType.FILTER, [entries, isPresent]];
}

/**
 * The keys of an index a lookup reads for its local field: the field itself for a compound index,
 * whose keys are lists, else each element of a list. A field that is not a list is no key of a
 * compound index, unless it is `multi` and so holds each of its fields' values.
 */
export function buildLookupKeys(
  definition: IndexDefinition,
  local: TermJson,
): TermJson {
  if (!isCompound(definition)) {
    return LookupKeys(local);
  }
  const key: TermJson = [TermType.MAKE_ARRAY, [local]];
  return definition.multi
    ? key
    : [TermType.BRANCH, [IsListTerm(local), key, [TermType.MAKE_ARRAY, []]]];
}

/** A read of every key of `keys`, a term answering a list, in the order the server returns them. */
export function readKeys(keys: TermJson): IndexedRead {
  return {
    lookup: (source, { index, key }) =>
      GetAllKeys(
        source,
        [TermType.MAP, [keys, buildFunction(key)]],
        index === undefined ? undefined : { index },
      ),
    matches: (value) => [TermType.CONTAINS, [keys, value]],
  };
}

/** Whether `key` is null, or a list with a null in it: no index holds one, and the server refuses to read it there. */
export function HoldsNull(key: TermJson): boolean {
  if (!IsList(key)) {
    return key === null;
  }
  const [type, elements] = key;
  return (
    type === TermType.MAKE_ARRAY && IsList(elements) && elements.includes(null)
  );
}

/**
 * Whether a key of `keys` may be one an index read refuses or never finds while a filter
 * compares it: null, an object, a list holding a list or either of those, or, for the primary key,
 * any list or text it cannot store.
 */
export function hasUnreadableKey(keys: TermJson, isPrimary: boolean): TermJson {
  const isUnreadable = buildFunction((key) => {
    const type: TermJson = [TermType.TYPE_OF, [key]];
    const isText: TermJson = [TermType.EQ, [type, TEXT_TYPE_NAME]];
    const isStorable: TermJson = isPrimary
      ? [TermType.NE, [[TermType.MATCH, [key, PRIMARY_KEY_TEXT]], null]]
      : true;
    const isPlain: TermJson = [
      TermType.CONTAINS,
      [[TermType.MAKE_ARRAY, PLAIN_TYPE_NAMES], type],
    ];
    return [TermType.NOT, [[TermType.BRANCH, [isText, isStorable, isPlain]]]];
  });
  const scalars: TermJson = isPrimary
    ? keys
    : [TermType.CONCAT_MAP, [keys, buildFunction(LookupKeys)]];
  return [TermType.CONTAINS, [scalars, isUnreadable]];
}

/**
 * Translates a read on a declared index: scoped reads use `<name>__i`,
 * cross-instance reads use `<name>` when it exists and scan otherwise.
 */
export function buildIndexedRead(
  target: IndexedReadTarget,
  read: IndexedRead,
): TermJson {
  const { tenantId, definition } = target;
  if (tenantId !== undefined) {
    return read.lookup(target.table, {
      index: instanceIndexName(target.indexName),
      key: (value) => buildInstanceKey(tenantId, definition, value),
    });
  }
  if (definition.crossInstance) {
    return read.lookup(target.source, {
      index: target.indexName,
      key: (value) => value,
    });
  }
  warnUnindexedCrossInstance(target);
  return [
    TermType.FILTER,
    [target.source, buildIndexPredicate(target, read.matches)],
  ];
}
