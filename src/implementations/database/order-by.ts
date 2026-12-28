import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";

import { Func } from "./external-read";
import {
  type DeclaredIndex,
  requiredPath,
  warnUnindexedCrossInstance,
} from "./indexes";
import { InKeyOrder } from "./key-order";
import { FindIndex, GetIndex } from "./schema";
import {
  type DecodingContext,
  IsListTerm,
  IsTableTerm,
  type QueryStage,
  ReadPath,
  StageNamed,
} from "./utils";

/** The table an `orderBy` sorts, and what its rows are for: a write, or a change feed. */
interface OrderedTable {
  schemaId: string;
  tableName: string;
  isWritten: boolean;
  isFeed: boolean;
}

const UNINDEXED_TYPES = ["NULL", "OBJECT"];
/** How deep a list is searched for a null or an object: a key holds lists, and lists in them. */
const LIST_DEPTH = 2;

/** Whether an index leaves `value` out: a null, an object, or a list that holds either. */
function isUnindexed(value: TermJson, depth: number = LIST_DEPTH): TermJson {
  const isRefused: TermJson = [
    TermType.CONTAINS,
    [
      [TermType.MAKE_ARRAY, UNINDEXED_TYPES],
      [TermType.TYPE_OF, [value]],
    ],
  ];
  if (depth === 0) {
    return isRefused;
  }
  const holdsRefused: TermJson = [
    TermType.CONTAINS,
    [value, Func((element) => isUnindexed(element, depth - 1))],
  ];
  return [TermType.BRANCH, [IsListTerm(value), holdsRefused, isRefused]];
}

/** The rows of `table` an index over `fields` leaves out, by primary key. */
function unindexedRows(table: TermJson, fields: string[]): TermJson {
  const lacks = Func((row) => [
    TermType.OR,
    fields.map((field) => [
      TermType.BRANCH,
      [
        [TermType.HAS_FIELDS, [row, requiredPath(field)]],
        isUnindexed(ReadPath(row, field)),
        true,
      ],
    ]),
  ]);
  return [TermType.FILTER, [InKeyOrder(table), lacks]];
}

/**
 * `table` in the order of its index, with the rows the index leaves out where a sort puts them:
 * first, or last when descending. Only a scan finds them, so an ascending read first compares the
 * two counts, and a descending one scans once the index is read to its end.
 */
function orderByIndex(
  table: TermJson,
  { indexName, definition }: DeclaredIndex,
  isDescending: boolean,
): TermJson {
  const index = isDescending ? [TermType.DESC, [indexName]] : indexName;
  const indexed: TermJson = [TermType.ORDER_BY, [table], { index }];
  const others = unindexedRows(table, definition.fields ?? [indexName]);
  const inOrder = { interleave: false };
  if (isDescending) {
    return [TermType.UNION, [indexed, others], inOrder];
  }
  const entries: TermJson = [
    TermType.BETWEEN,
    [table, [TermType.MINVAL], [TermType.MAXVAL]],
    { index: indexName },
  ];
  const holdsEveryRow: TermJson = [
    TermType.EQ,
    [
      [TermType.COUNT, [table]],
      [TermType.COUNT, [entries]],
    ],
  ];
  return [
    TermType.BRANCH,
    [holdsEveryRow, indexed, [TermType.UNION, [others, indexed], inOrder]],
  ];
}

function sort(
  prev: TermJson,
  fields: string[],
  isDescending: boolean,
): TermJson {
  const direction = isDescending ? TermType.DESC : TermType.ASC;
  const keys = fields.map((field) => [
    direction,
    [field.includes(".") ? Func((row) => ReadPath(row, field)) : field],
  ]);
  return [TermType.ORDER_BY, [prev, ...keys]];
}

/**
 * Orders by an index only when it is a `crossInstance` index on a table term, and not `multi`: that
 * one holds a document once per element. A write needs the table's own rows, which the server does
 * not find in a union, so it sorts them. A change feed follows the index alone.
 */
export function handleOrderBy(
  prev: TermJson,
  stage: QueryStage,
  _context: DecodingContext,
  { schemaId, tableName, isWritten, isFeed }: OrderedTable,
): TermJson {
  const { options } = StageNamed(stage, "orderBy");
  const indexName = options.index;
  const isDescending = options.direction === "desc";

  const definition = FindIndex(schemaId, tableName, indexName);
  if (definition && !definition.multi && IsTableTerm(prev)) {
    const declared = { schemaId, tableName, indexName, definition };
    if (!definition.crossInstance) {
      warnUnindexedCrossInstance(declared);
    } else if (isFeed) {
      const index = isDescending ? [TermType.DESC, [indexName]] : indexName;
      return [TermType.ORDER_BY, [prev], { index }];
    } else if (!isWritten) {
      return orderByIndex(prev, declared, isDescending);
    }
  }
  const { fields } = GetIndex(schemaId, tableName, indexName);
  return sort(
    isWritten ? prev : InKeyOrder(prev),
    fields ?? [indexName],
    isDescending,
  );
}
