import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";

import { FindIndex, GetIndex, HasCrossInstanceIndex } from "./schema";
import {
  buildGroupKey,
  buildIndexedOrderBy,
  buildIndexScanValues,
  type DeclaredIndex,
  warnUnindexedCrossInstance,
} from "./indexes";
import { DecodeFunction, DecodeOperand, DecodeValue } from "./expression";
import { SortInstance } from "./instance-sort";
import { InKeyOrder } from "./key-order";
import { PluckedLookup } from "./plucked-lookup";
import { FiltersBeforeSort } from "./sort-filters";
import {
  allocateArgNumber,
  type DecodingContext,
  LookupKeys,
  type QueryStage,
  ReadPath,
  StageNamed,
} from "./utils";

export type StreamTable = Pick<DeclaredIndex, "schemaId" | "tableName"> & {
  isWritten: boolean;
};

type StreamStageHandler = (
  prev: TermJson,
  stage: QueryStage,
  context: DecodingContext,
  table: StreamTable,
  singleElement: boolean,
) => TermJson;

const STREAM_STAGE_MAP = new Map<string, StreamStageHandler>([
  ["arg", (prev) => prev],
  ["changes", handleChanges],
  ["key", handleKey],
  ["default", handleDefault],
  ["map", handleMap],
  ["filter", handleFilter],
  ["pluck", handlePluck],
  ["without", handleWithout],
  ["union", handleUnion],
  ["join", handleJoin],
  ["lookup", handleLookup],
  ["group", handleGroup],
  ["slice", handleSlice],
  ["nth", handleNth],
  ["count", handleCount],
  ["sum", handleFieldReduction("sum", TermType.SUM)],
  ["avg", handleFieldReduction("avg", TermType.AVG)],
  ["min", handleFieldExtreme("min", TermType.MIN)],
  ["max", handleFieldExtreme("max", TermType.MAX)],
  ["distinct", handleDistinct],
]);

const REDUCTION_STAGES = new Set(["nth", "count", "sum", "avg", "min", "max"]);

export function applyStreamStages(
  prev: TermJson,
  stages: QueryStage[],
  context: DecodingContext,
  table: StreamTable,
  initialSingleElement = false,
) {
  const start = table.isWritten
    ? { term: prev, stages }
    : SortInstance(prev, stages, table);
  let term = start.term;
  let isChangeStream = false;
  let singleElement = initialSingleElement;

  for (const stage of start.stages) {
    if (stage.stage === "changes") {
      isChangeStream = true;
    }
    if (answersOneValue(stage)) {
      singleElement = true;
    }
    if (stage.stage === "map" && singleElement) {
      term = handleMapSingle(term, stage, context);
      continue;
    }
    if (stage.stage === "orderBy") {
      term = handleOrderBy(term, stage, context, table, stages);
      continue;
    }
    const handler = STREAM_STAGE_MAP.get(stage.stage);
    if (!handler) {
      throw new Error(`Unimplemented stream stage: ${stage.stage}`);
    }
    term = handler(term, stage, context, table, singleElement);
  }

  return { term, isChangeStream, singleElement };
}

/** Whether what follows `stage` reads one value: a reduction, or the list `distinct()` answers. */
function answersOneValue(stage: QueryStage): boolean {
  return (
    REDUCTION_STAGES.has(stage.stage) ||
    (stage.stage === "distinct" && !stage.options?.field)
  );
}

function handleChanges(prev: TermJson): TermJson {
  return [TermType.CHANGES, [prev]];
}

function handleKey(
  prev: TermJson,
  stage: QueryStage,
  context: DecodingContext,
  _table: StreamTable,
  singleElement: boolean,
): TermJson {
  const [fieldName, defaultValue] = StageNamed(stage, "key").args;
  const field = DecodeValue(fieldName, context);
  const fallback = DecodeOperand(defaultValue, context);
  if (fallback === undefined) {
    return [TermType.BRACKET, [prev, field]];
  }
  const withFallback = (target: TermJson): TermJson => [
    TermType.DEFAULT,
    [[TermType.BRACKET, [target, field]], fallback],
  ];
  return singleElement
    ? withFallback(prev)
    : [TermType.MAP, [prev, rowFunction(withFallback)]];
}

function rowFunction(body: (row: TermJson) => TermJson | undefined): TermJson {
  const argId = allocateArgNumber();
  const row: TermJson = [TermType.VAR, [argId]];
  return [TermType.FUNC, [[TermType.MAKE_ARRAY, [argId]], body(row)]];
}

function handleDefault(
  prev: TermJson,
  stage: QueryStage,
  context: DecodingContext,
): TermJson {
  const [value] = StageNamed(stage, "default").args;
  return [TermType.DEFAULT, [prev, DecodeOperand(value, context)]];
}

function handleMap(
  prev: TermJson,
  stage: QueryStage,
  context: DecodingContext,
): TermJson {
  const [func] = StageNamed(stage, "map").args;
  const mapper = rowFunction((row) => DecodeFunction(func, context, [row]));
  return [TermType.MAP, [prev, mapper]];
}

function handleMapSingle(
  prev: TermJson,
  stage: QueryStage<"map">,
  context: DecodingContext,
): TermJson {
  const [func] = stage.args;
  return unlessNull(prev, (row) => DecodeFunction(func, context, [row]));
}

/** What `body` makes of the one value `term` answers, or null when it answers none. */
function unlessNull(
  term: TermJson,
  body: (value: TermJson) => TermJson | undefined,
): TermJson {
  const present = rowFunction((value) => [
    TermType.BRANCH,
    [[TermType.EQ, [value, null]], null, body(value)],
  ]);
  return [TermType.FUNCALL, [present, term]];
}

function handleFilter(
  prev: TermJson,
  stage: QueryStage,
  context: DecodingContext,
): TermJson {
  const [func] = StageNamed(stage, "filter").args;
  const predicate = rowFunction((row) => DecodeFunction(func, context, [row]));
  return [TermType.FILTER, [prev, predicate]];
}

function handlePluck(
  prev: TermJson,
  stage: QueryStage,
  _context: DecodingContext,
  _table: StreamTable,
  singleElement: boolean,
): TermJson {
  const [fields] = StageNamed(stage, "pluck").args;
  const pluck = (source: TermJson): TermJson => [
    TermType.PLUCK,
    [source, ...fields],
  ];
  return singleElement ? unlessNull(prev, pluck) : pluck(prev);
}

function handleWithout(prev: TermJson, stage: QueryStage): TermJson {
  const [fields] = StageNamed(stage, "without").args;
  return [TermType.WITHOUT, [prev, ...fields]];
}

function buildRightStages(
  stage: QueryStage<"union" | "join" | "lookup">,
): QueryStage[] {
  return stage.args[0].build();
}

function handleUnion(
  prev: TermJson,
  stage: QueryStage,
  context: DecodingContext,
): TermJson {
  const rightStages = buildRightStages(StageNamed(stage, "union"));
  const rightTerm = context.unionSide(rightStages).buildTerm();
  return [TermType.UNION, [prev, rightTerm]];
}

function handleJoin(
  prev: TermJson,
  stage: QueryStage,
  context: DecodingContext,
): TermJson {
  const join = StageNamed(stage, "join");
  const innerOnly = join.options?.innerOnly ?? false;
  const rightStages = buildRightStages(join);
  const rightTerm = context.subQuery(rightStages).buildTerm();
  const [, predicate, mapper] = join.args;

  const joinType = innerOnly ? TermType.INNER_JOIN : TermType.OUTER_JOIN;

  const predArgId = allocateArgNumber();
  const predArgId2 = allocateArgNumber();
  const predLeft: TermJson = [TermType.VAR, [predArgId]];
  const predRight: TermJson = [TermType.VAR, [predArgId2]];
  const predBody = DecodeFunction(predicate, context, [predLeft, predRight]);
  const predicateTerm: TermJson = [
    TermType.FUNC,
    [[TermType.MAKE_ARRAY, [predArgId, predArgId2]], predBody],
  ];

  const joinResult: TermJson = [joinType, [prev, rightTerm, predicateTerm]];

  const mapArgId = allocateArgNumber();
  const mapRow: TermJson = [TermType.VAR, [mapArgId]];
  const leftAccess: TermJson = [TermType.BRACKET, [mapRow, "left"]];
  const rightAccess: TermJson = innerOnly
    ? [TermType.BRACKET, [mapRow, "right"]]
    : [TermType.DEFAULT, [[TermType.BRACKET, [mapRow, "right"]], null]];

  const mapBody = DecodeFunction(mapper, context, [leftAccess, rightAccess]);
  const mapperTerm: TermJson = [
    TermType.FUNC,
    [[TermType.MAKE_ARRAY, [mapArgId]], mapBody],
  ];

  return [TermType.MAP, [joinResult, mapperTerm]];
}

function handleLookup(
  prev: TermJson,
  stage: QueryStage,
  context: DecodingContext,
  _table: StreamTable,
  singleElement: boolean,
): TermJson {
  const lookup = StageNamed(stage, "lookup");
  const rightStages = buildRightStages(lookup);
  const rightQuery = context.subQuery(rightStages);
  const { localKey, otherKey } = lookup.options;

  const mapArgId = allocateArgNumber();
  const row: TermJson = [TermType.VAR, [mapArgId]];
  const localField: TermJson = [
    TermType.DEFAULT,
    [[TermType.BRACKET, [row, localKey]], ""],
  ];

  const lookupResult =
    rightQuery.externalLookup(otherKey, localField) ??
    rightQuery.indexedLookup(otherKey, localField) ??
    PluckedLookup(rightStages, otherKey, localField, context) ??
    buildFieldLookup(rightQuery.buildTerm(), otherKey, localField);
  const coerced: TermJson = [TermType.COERCE_TO, [lookupResult, "array"]];

  const isArray: TermJson = [TermType.TYPE_OF, [localField]];
  const branchResult: TermJson = [
    TermType.BRANCH,
    [
      [TermType.EQ, [isArray, "ARRAY"]],
      coerced,
      [TermType.DEFAULT, [[TermType.NTH, [lookupResult, 0]], null]],
    ],
  ];

  const merged: TermJson = [
    TermType.MERGE,
    [row, { [localKey]: [TermType.LITERAL, [branchResult]] }],
  ];

  if (singleElement) {
    const found: TermJson = [
      TermType.BRANCH,
      [[TermType.EQ, [row, null]], null, merged],
    ];
    return [
      TermType.FUNCALL,
      [[TermType.FUNC, [[TermType.MAKE_ARRAY, [mapArgId]], found]], prev],
    ];
  } else {
    return [
      TermType.MAP,
      [prev, [TermType.FUNC, [[TermType.MAKE_ARRAY, [mapArgId]], merged]]],
    ];
  }
}

/** The rows of `rightTerm` whose field `otherKey` holds one of the keys in `localField`. */
function buildFieldLookup(
  rightTerm: TermJson,
  otherKey: string,
  localField: TermJson,
): TermJson {
  const keys = LookupKeys(localField);
  const predicate = rowFunction((row) => [
    TermType.CONTAINS,
    [keys, ReadPath(row, otherKey)],
  ]);
  return [TermType.FILTER, [rightTerm, predicate]];
}

function handleGroup(
  prev: TermJson,
  stage: QueryStage,
  context: DecodingContext,
  table: StreamTable,
): TermJson {
  const group = StageNamed(stage, "group");
  const { index } = group.options;
  const definition = GetIndex(table.schemaId, table.tableName, index);
  const [func] = group.args;
  const [argNumbers] = func.args;

  const mapArgId = allocateArgNumber();
  const row: TermJson = [TermType.VAR, [mapArgId]];
  const reductionAccess: TermJson = [TermType.BRACKET, [row, "reduction"]];
  const groupAccess: TermJson = [TermType.BRACKET, [row, "group"]];

  const oldArgs0 = context.args[argNumbers[0]];
  const oldArgs1 = context.args[argNumbers[1]];

  context.args[argNumbers[0]] = (subQuery: QueryStage[]) =>
    applyStreamStages(reductionAccess, subQuery, context, table).term;
  context.args[argNumbers[1]] = () => groupAccess;

  const body = DecodeOperand(func.args[1], context);

  if (oldArgs0 !== undefined) {
    context.args[argNumbers[0]] = oldArgs0;
  } else {
    delete context.args[argNumbers[0]];
  }
  if (oldArgs1 !== undefined) {
    context.args[argNumbers[1]] = oldArgs1;
  } else {
    delete context.args[argNumbers[1]];
  }

  const mapperFunc: TermJson = [
    TermType.FUNC,
    [[TermType.MAKE_ARRAY, [mapArgId]], body],
  ];

  const grouped: TermJson = [
    TermType.GROUP,
    [prev, buildGroupKey(index, definition)],
  ];
  const ungrouped: TermJson = [TermType.UNGROUP, [grouped]];

  return [TermType.MAP, [ungrouped, mapperFunc]];
}

function isTableTerm(term: TermJson): boolean {
  return Array.isArray(term) && term[0] === TermType.TABLE;
}

function buildNonIndexedOrderBy(
  prev: TermJson,
  indexName: string,
  schemaId: string,
  tableName: string,
  isDescending: boolean,
): TermJson {
  const index = GetIndex(schemaId, tableName, indexName);
  const direction = isDescending ? TermType.DESC : TermType.ASC;
  const indexFields = index.fields ?? [indexName];
  const fields = indexFields.map((field) => [
    direction,
    [field.includes(".") ? rowFunction((row) => ReadPath(row, field)) : field],
  ]);

  if (fields.length === 1) {
    return [TermType.ORDER_BY, [prev, fields[0]]];
  }
  return [TermType.ORDER_BY, [prev, ...fields]];
}

/**
 * Chooses the index on the bare table, before a read sorted in memory runs the filters of
 * {@link FiltersBeforeSort}.
 * Orders by an index only when it is a `crossInstance` index on a table term, and not `multi`: that
 * one holds a document once per element.
 * A scoped orderBy that reaches this handler stays unindexed: an index would drop documents missing
 * the field.
 */
function handleOrderBy(
  prev: TermJson,
  stage: QueryStage<"orderBy">,
  context: DecodingContext,
  { schemaId, tableName, isWritten }: StreamTable,
  stages: QueryStage[],
): TermJson {
  const { options } = stage;
  const indexName = options.index;
  const isDescending = options.direction === "desc";

  const definition = FindIndex(schemaId, tableName, indexName);
  if (definition && !definition.multi && isTableTerm(prev)) {
    if (definition.crossInstance) {
      return buildIndexedOrderBy(prev, indexName, isDescending);
    }
    warnUnindexedCrossInstance({ schemaId, tableName, indexName, definition });
  }
  const filters =
    isWritten || context.isUnionSide ? [] : FiltersBeforeSort(stages, stage);
  const rows = filters.reduce(
    (term, filter) => handleFilter(term, filter, context),
    prev,
  );
  return buildNonIndexedOrderBy(
    isWritten ? prev : InKeyOrder(rows),
    indexName,
    schemaId,
    tableName,
    isDescending,
  );
}

function handleSlice(
  prev: TermJson,
  stage: QueryStage,
  context: DecodingContext,
): TermJson {
  const offset = DecodeOperand(stage.args[0], context);
  const count =
    stage.args[1] !== undefined
      ? DecodeOperand(stage.args[1], context)
      : undefined;

  let result = prev;
  if (offset !== 0) {
    result = [TermType.SKIP, [result, offset]];
  }
  if (count !== undefined) {
    result = [TermType.LIMIT, [result, count]];
  }
  return result;
}

function handleNth(
  prev: TermJson,
  stage: QueryStage,
  context: DecodingContext,
): TermJson {
  const n = DecodeOperand(stage.args[0], context);
  return [TermType.DEFAULT, [[TermType.NTH, [prev, n]], null]];
}

function buildMappedDistinct(prev: TermJson, field: string): TermJson {
  return [
    TermType.DISTINCT,
    [
      [
        TermType.MAP,
        [prev, rowFunction((row) => [TermType.BRACKET, [row, field]])],
      ],
    ],
  ];
}

function buildFieldDistinct(
  prev: TermJson,
  field: string,
  schemaId: string,
  tableName: string,
): TermJson {
  if (!isTableTerm(prev)) {
    return buildMappedDistinct(prev, field);
  }
  if (HasCrossInstanceIndex(schemaId, tableName, field)) {
    return [TermType.DISTINCT, [prev], { index: field }];
  }
  const definition = FindIndex(schemaId, tableName, field);
  if (!definition) {
    return buildMappedDistinct(prev, field);
  }
  const index = { schemaId, tableName, indexName: field, definition };
  return [TermType.DISTINCT, [buildIndexScanValues(prev, index)]];
}

function handleCount(
  prev: TermJson,
  stage: QueryStage,
  _context: DecodingContext,
  { schemaId, tableName }: StreamTable,
): TermJson {
  const field = StageNamed(stage, "count").options?.field;
  if (!field) {
    return [TermType.COUNT, [prev]];
  }
  return [
    TermType.COUNT,
    [buildFieldDistinct(prev, field, schemaId, tableName)],
  ];
}

function handleFieldReduction(
  name: "sum" | "avg",
  term: number,
): StreamStageHandler {
  return (prev, stage) => {
    const field = StageNamed(stage, name).options?.field;
    return field ? [term, [prev, field]] : [term, [prev]];
  };
}

function handleFieldExtreme(
  name: "min" | "max",
  term: number,
): StreamStageHandler {
  return (prev, stage) => {
    const field = StageNamed(stage, name).options?.field;
    return field
      ? [TermType.BRACKET, [[term, [prev, field]], field]]
      : [term, [prev]];
  };
}

function handleDistinct(
  prev: TermJson,
  stage: QueryStage,
  _context: DecodingContext,
  { schemaId, tableName }: StreamTable,
): TermJson {
  const field = StageNamed(stage, "distinct").options?.field;
  if (!field) {
    return [TermType.DISTINCT, [prev]];
  }
  return buildFieldDistinct(prev, field, schemaId, tableName);
}
