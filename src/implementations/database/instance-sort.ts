import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import { IsQueryStage } from "@antelopejs/interface-database/common";

import { FindIndex, GetTable } from "./schema";
import {
  buildInstanceInKeyOrder,
  buildSortedPage,
  type DeclaredIndex,
  type InstanceScope,
  sortedField,
} from "./indexes";
import {
  IsList,
  IsNumber,
  IsObject,
  IsTermJson,
  IsText,
  type QueryStage,
  TENANT_ID_FIELD,
} from "./utils";

/** The most sorted rows a page reads through an index: a longer read gives writes time to move rows in it. */
const MAX_INDEXED_PAGE_END = 1000;

/** What a query has read so far, and the stages left to apply to it. */
interface StagedRead {
  term: TermJson;
  stages: QueryStage[];
}

/** The table and instance `term` reads when it is a whole-instance scope; undefined for any other term. */
function instanceScopeOf(term: TermJson): InstanceScope | undefined {
  if (!IsList(term) || term[0] !== TermType.GET_ALL || !IsList(term[1])) {
    return undefined;
  }
  const [table, tenantId, ...otherKeys] = term[1];
  const options = term[2];
  const isWhole =
    IsObject(options) &&
    "index" in options &&
    options.index === TENANT_ID_FIELD &&
    otherKeys.length === 0;
  return isWhole && IsTermJson(table) && IsText(tenantId)
    ? { table, tenantId }
    : undefined;
}

/** How many sorted rows `stage` reads, skipped ones included: all of them unless it is a slice of constant bounds. */
function pageEnd(stage: QueryStage | undefined): number {
  if (!IsQueryStage(stage, "slice")) {
    return Infinity;
  }
  const [offset, count] = stage.args;
  return IsNumber(offset) && IsNumber(count) && offset >= 0 && count >= 0
    ? offset + count
    : Infinity;
}

/** Whether only filters stand between `sort` and a count of the rows, which is the same in any order. */
export function IsOnlyCounted(
  stages: QueryStage[],
  sort: QueryStage<"orderBy">,
): boolean {
  const next = stages
    .slice(stages.indexOf(sort) + 1)
    .find(({ stage }) => stage !== "filter");
  return IsQueryStage(next, "count") && !next.options?.field;
}

/**
 * The term and stages that answer `stages` over `term`: both unchanged, unless `stages` start by
 * sorting a whole instance by a declared index of one top-level field. A page of its first rows is
 * then read from the index. Any other read keeps the sort in memory, since a longer read of the
 * index would lose or repeat the rows that change during it, but takes its rows in the `_id` order
 * the index gives tied rows, so that its pages continue the indexed ones. `buildSortedPage` reads no
 * boolean from the index, so a boolean field changes nothing.
 */
export function SortInstance(
  term: TermJson,
  stages: QueryStage[],
  { schemaId, tableName }: Pick<DeclaredIndex, "schemaId" | "tableName">,
): StagedRead {
  const [first, ...rest] = stages;
  const scope = instanceScopeOf(term);
  if (!scope || !IsQueryStage(first, "orderBy")) {
    return { term, stages };
  }
  const { index: indexName, direction } = first.options;
  const definition = FindIndex(schemaId, tableName, indexName);
  const field = definition && sortedField(indexName, definition);
  if (
    !definition ||
    field === undefined ||
    GetTable(schemaId, tableName).fields[field] === "boolean"
  ) {
    return { term, stages };
  }
  const isDescending = direction === "desc";
  const end = pageEnd(rest[0]);
  if (end > MAX_INDEXED_PAGE_END) {
    return { term: buildInstanceInKeyOrder(scope, isDescending), stages };
  }
  const sort = { ...scope, indexName, definition, field, isDescending };
  return { term: buildSortedPage(sort, end), stages: rest };
}
