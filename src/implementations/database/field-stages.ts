import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";

import { DecodeOperand, DecodeValue } from "./expression";
import { Func } from "./external-read";
import type { StreamTable } from "./stream";
import { type DecodingContext, type QueryStage, StageNamed } from "./utils";

/** `body` applied to the one row of `prev`, or to each element of the stream it answers. */
function perRow(
  prev: TermJson,
  singleElement: boolean,
  body: (row: TermJson) => TermJson,
): TermJson {
  return singleElement ? body(prev) : [TermType.MAP, [prev, Func(body)]];
}

/**
 * `stages` with each `key(field).default(value)` read as `key(field, value)`: a field read from a
 * stream leaves out the rows without it, so a `default` that ran after it would never see them.
 */
export function withKeyFallbacks(stages: QueryStage[]): QueryStage[] {
  return stages.reduce<QueryStage[]>((read, stage) => {
    const previous = read.at(-1);
    const isFallback =
      stage.stage === "default" &&
      stage.args[0] !== undefined &&
      previous?.stage === "key" &&
      previous.args[1] === undefined;
    return isFallback
      ? [
          ...read.slice(0, -1),
          { ...previous, args: [previous.args[0], stage.args[0]] },
        ]
      : [...read, stage];
  }, []);
}

export function handleKey(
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
  return perRow(prev, singleElement, (row) => [
    TermType.DEFAULT,
    [[TermType.BRACKET, [row, field]], fallback],
  ]);
}

export function handleDefault(
  prev: TermJson,
  stage: QueryStage,
  context: DecodingContext,
  _table: StreamTable,
  singleElement: boolean,
): TermJson {
  const [value] = StageNamed(stage, "default").args;
  const fallback = DecodeOperand(value, context);
  return perRow(prev, singleElement, (row) => [
    TermType.DEFAULT,
    [row, fallback],
  ]);
}
