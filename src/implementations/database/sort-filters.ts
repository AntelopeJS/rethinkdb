import {
  IsQueryStage,
  type QueryValue,
} from "@antelopejs/interface-database/common";
import { IsValueProxy } from "@antelopejs/interface-database";

import { IsLiteralMatch } from "./expression";
import { IsNumber, IsText, type QueryStage } from "./utils";

type Constant = string | number | boolean | Date | null | undefined;

/** The stages that answer documents when the rows they read are documents. */
const DOCUMENT_STAGES = new Set(["filter", "orderBy", "lookup", "slice"]);
const COMPARISONS = new Set([
  "eq",
  "ne",
  "cmp_gt",
  "cmp_ge",
  "cmp_lt",
  "cmp_le",
]);

/** Whether `value` is a literal the server compares with a value of any type. */
function isConstant(value: unknown): value is Constant {
  return (
    value === undefined ||
    value === null ||
    typeof value === "boolean" ||
    IsText(value) ||
    IsNumber(value) ||
    (value instanceof Date && !Number.isNaN(value.getTime()))
  );
}

/**
 * Whether the server answers `condition` for every document the argument `row` stands for: it only
 * compares `row.key(name)`, or a constant default, with a constant, or searches it for a literal
 * text, and combines such tests with `and`, `or` and `not`. Any other shape may fail on a document.
 */
function cannotFail(condition: QueryValue, row: number): boolean {
  if (!IsValueProxy(condition)) {
    return false;
  }
  const [source, field, ...rest] = condition.build();
  const hasDefault =
    IsQueryStage(rest[0], "default") && rest[0].args.every(isConstant);
  const [comparison, ...logic] = hasDefault ? rest.slice(1) : rest;
  return (
    IsQueryStage(source, "arg") &&
    source.args[0] === row &&
    IsQueryStage(field, "obj_index") &&
    IsText(field.args[0]) &&
    isConstant(field.args[1]) &&
    (IsLiteralMatch(comparison) ||
      (COMPARISONS.has(comparison?.stage) &&
        comparison.args.every(isConstant))) &&
    logic.every(
      (stage) =>
        IsQueryStage(stage, "not") ||
        ((IsQueryStage(stage, "and") || IsQueryStage(stage, "or")) &&
          cannotFail(stage.args[0], row)),
    )
  );
}

function isSafeFilter(stage: QueryStage): boolean {
  if (!IsQueryStage(stage, "filter")) {
    return false;
  }
  const [[row], body] = stage.args[0].args;
  return cannotFail(body, row);
}

/**
 * The filters right after `sort` in `stages` that may run before it as well, so that the server
 * sorts only the rows they keep. They stop at the first whose predicate could fail on a document:
 * run before the sort, it would fail a page that ends before that document. They run after the sort
 * too: a sort that reads an index runs none of them before it.
 *
 * There are none when a stage before the sort may answer anything but documents, as the `arg` of a
 * group's rows may, nor when a union follows.
 */
export function FiltersBeforeSort(
  stages: QueryStage[],
  sort: QueryStage<"orderBy">,
): QueryStage[] {
  const position = stages.indexOf(sort);
  const earlier = stages.slice(0, position);
  const later = stages.slice(position + 1);
  if (
    !earlier.every(({ stage }) => DOCUMENT_STAGES.has(stage)) ||
    later.some(({ stage }) => stage === "union")
  ) {
    return [];
  }
  const end = later.findIndex((stage) => !isSafeFilter(stage));
  return end === -1 ? later : later.slice(0, end);
}
