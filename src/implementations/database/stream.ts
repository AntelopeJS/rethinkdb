import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";

import { FindIndex, HasCrossInstanceIndex } from "./schema";
import { buildIndexScanValues, type DeclaredIndex } from "./indexes";
import { buildGroupKey, readGroupKey } from "./group-key";
import { DecodeFunction, DecodeOperand } from "./expression";
import { handleDefault, handleKey, withKeyFallbacks } from "./field-stages";
import { IsOnlyCounted, SortInstance } from "./instance-sort";
import { handleOrderBy } from "./order-by";
import { Interleaved } from "./key-order";
import { PluckedLookup } from "./plucked-lookup";
import { FiltersBeforeSort } from "./sort-filters";
import {
  allocateArgNumber,
  type DecodingContext,
  Func,
  IsListTerm,
  IsTableTerm,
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
  const isFeed = stages.some(({ stage }) => stage === "changes");

  for (const stage of withKeyFallbacks(start.stages)) {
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
      if (!table.isWritten && !isFeed && IsOnlyCounted(stages, stage)) {
        continue;
      }
      const filters =
        table.isWritten || context.isUnionSide
          ? []
          : FiltersBeforeSort(stages, stage);
      const rows = filters.reduce(
        (read, filter) => handleFilter(read, filter, context),
        term,
      );
      term = handleOrderBy(term, rows, stage, { ...table, isFeed });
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
  return [TermType.CHANGES, [Interleaved(prev)]];
}

function handleMap(
  prev: TermJson,
  stage: QueryStage,
  context: DecodingContext,
): TermJson {
  const [func] = StageNamed(stage, "map").args;
  const mapper = Func((row) => DecodeFunction(func, context, [row]));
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
  const present = Func((value) => [
    TermType.BRANCH,
    [[TermType.EQ, [value, null]], null, body(value)],
  ]);
  return [TermType.FUNCALL, [present, term]];
}

/** The predicate of a `filter` stage, a function of the row. */
export function FilterPredicate(
  stage: QueryStage,
  context: DecodingContext,
): TermJson {
  const [func] = StageNamed(stage, "filter").args;
  return Func((row) => DecodeFunction(func, context, [row]));
}

function handleFilter(
  prev: TermJson,
  stage: QueryStage,
  context: DecodingContext,
): TermJson {
  return [TermType.FILTER, [prev, FilterPredicate(stage, context)]];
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
  return [TermType.UNION, [prev, rightTerm], { interleave: false }];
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
    [
      [TermType.MAKE_ARRAY, [predArgId, predArgId2]],
      [TermType.DEFAULT, [predBody, false]],
    ],
  ];

  const joinResult: TermJson = [joinType, [prev, rightTerm, predicateTerm]];

  const mapperTerm = Func((mapRow) => {
    const leftAccess: TermJson = [TermType.BRACKET, [mapRow, "left"]];
    const rightAccess: TermJson = innerOnly
      ? [TermType.BRACKET, [mapRow, "right"]]
      : [TermType.DEFAULT, [[TermType.BRACKET, [mapRow, "right"]], null]];
    return DecodeFunction(mapper, context, [leftAccess, rightAccess]);
  });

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

  const mergeRow = (row: TermJson): TermJson => {
    const localField: TermJson = [
      TermType.DEFAULT,
      [[TermType.BRACKET, [row, localKey]], null],
    ];
    const lookupResult =
      rightQuery.externalLookup(otherKey, localField) ??
      rightQuery.indexedLookup(otherKey, localField) ??
      PluckedLookup(rightStages, otherKey, localField, context) ??
      buildFieldLookup(rightQuery.buildTerm(), otherKey, localField);
    const coerced: TermJson = [TermType.COERCE_TO, [lookupResult, "array"]];
    const branchResult: TermJson = [
      TermType.BRANCH,
      [
        [TermType.EQ, [localField, null]],
        null,
        IsListTerm(localField),
        coerced,
        [TermType.DEFAULT, [[TermType.NTH, [lookupResult, 0]], null]],
      ],
    ];
    return [
      TermType.MERGE,
      [row, { [localKey]: [TermType.LITERAL, [branchResult]] }],
    ];
  };

  return singleElement
    ? unlessNull(prev, mergeRow)
    : [TermType.MAP, [prev, Func(mergeRow)]];
}

/** The rows of `rightTerm` whose field `otherKey` holds one of the keys in `localField`. */
function buildFieldLookup(
  rightTerm: TermJson,
  otherKey: string,
  localField: TermJson,
): TermJson {
  const keys = LookupKeys(localField);
  const predicate = Func((row) => [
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
  const definition = FindIndex(table.schemaId, table.tableName, index) ?? {};
  const [func] = group.args;
  const [argNumbers] = func.args;

  const mapperFunc = Func((row) => {
    const reductionAccess: TermJson = [TermType.BRACKET, [row, "reduction"]];
    const groupAccess: TermJson = readGroupKey(index, definition, [
      TermType.BRACKET,
      [row, "group"],
    ]);
    return context.withArgs(
      {
        [argNumbers[0]]: (subQuery: QueryStage[]) =>
          applyStreamStages(reductionAccess, subQuery, context, table).term,
        [argNumbers[1]]: () => groupAccess,
      },
      () => DecodeOperand(func.args[1], context),
    );
  });

  const grouped: TermJson = [
    TermType.GROUP,
    [prev, buildGroupKey(index, definition)],
  ];
  const ungrouped: TermJson = [TermType.UNGROUP, [grouped]];

  return [TermType.MAP, [ungrouped, mapperFunc]];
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

/** The distinct values of `field`. A field read from a stream leaves out the rows without it. */
function buildMappedDistinct(prev: TermJson, field: string): TermJson {
  return [TermType.DISTINCT, [[TermType.BRACKET, [prev, field]]]];
}

function buildFieldDistinct(
  prev: TermJson,
  field: string,
  schemaId: string,
  tableName: string,
): TermJson {
  if (!IsTableTerm(prev)) {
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
