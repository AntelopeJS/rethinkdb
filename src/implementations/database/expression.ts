import assert from "node:assert";
import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import { IsQuery, IsValueProxy } from "@antelopejs/interface-database";
import {
  IsQueryStage,
  type Value,
} from "@antelopejs/interface-database/common";

import {
  type DecodingContext,
  Func,
  IsList,
  IsObject,
  IsText,
  PRIMARY_KEY_FIELD,
  type QueryStage,
  StageNamed,
  TENANT_ID_FIELD,
} from "./utils";

type StageHandler = (expr: ExpressionBuilder, ...args: any[]) => TermJson;

interface ExpressionBuilder {
  value: TermJson;
  context: DecodingContext;
}

const SIMPLE_STAGE_MAP = new Map<string, number>([
  ["default", TermType.DEFAULT],
  ["and", TermType.AND],
  ["or", TermType.OR],
  ["not", TermType.NOT],
  ["sub", TermType.SUB],
  ["mul", TermType.MUL],
  ["div", TermType.DIV],
  ["mod", TermType.MOD],
  ["round", TermType.ROUND],
  ["ceil", TermType.CEIL],
  ["floor", TermType.FLOOR],
  ["bit_and", TermType.BIT_AND],
  ["bit_or", TermType.BIT_OR],
  ["bit_xor", TermType.BIT_XOR],
  ["bit_not", TermType.BIT_NOT],
  ["bit_lshift", TermType.BIT_SAL],
  ["bit_rshift", TermType.BIT_SAR],
  ["cmp_gt", TermType.GT],
  ["cmp_ge", TermType.GE],
  ["cmp_lt", TermType.LT],
  ["cmp_le", TermType.LE],
  ["str_upcase", TermType.UPCASE],
  ["str_downcase", TermType.DOWNCASE],
  ["str_concat", TermType.ADD],
  ["arr_empty", TermType.IS_EMPTY],
  ["arr_count", TermType.COUNT],
  ["arr_sum", TermType.SUM],
  ["arr_avg", TermType.AVG],
  ["arr_min", TermType.MIN],
  ["arr_max", TermType.MAX],
  ["arr_includes", TermType.CONTAINS],
  ["obj_keys", TermType.KEYS],
  ["obj_values", TermType.VALUES],
  ["date_tod", TermType.TIME_OF_DAY],
  ["date_year", TermType.YEAR],
  ["date_month", TermType.MONTH],
  ["date_day", TermType.DAY],
  ["date_dow", TermType.DAY_OF_WEEK],
  ["date_doy", TermType.DAY_OF_YEAR],
  ["date_hours", TermType.HOURS],
  ["date_minutes", TermType.MINUTES],
  ["date_seconds", TermType.SECONDS],
  ["date_epoch", TermType.TO_EPOCH_TIME],
]);

const MILLISECONDS_PER_SECOND = 1000;

/** `ADD` refuses a null, which the contract answers null for, and only the server knows an expression's value. */
function AddTerm(value: TermJson, operand: TermJson): TermJson {
  if (operand === null) {
    return null;
  }
  const sum: TermJson = [TermType.ADD, [value, operand]];
  return Array.isArray(operand)
    ? [TermType.BRANCH, [[TermType.EQ, [operand, null]], null, sum]]
    : sum;
}

/** An `undefined` operand asks whether the value is absent: a missing field, which the server refuses to read, or null. */
function ComparedWith(term: typeof TermType.EQ | typeof TermType.NE) {
  return (expr: ExpressionBuilder, operand?: TermJson): TermJson =>
    operand === undefined
      ? [term, [[TermType.DEFAULT, [expr.value, null]], null]]
      : [term, [expr.value, operand]];
}

/** A bound of `during` as a time: a number is milliseconds since the UNIX epoch, as `new Date(n)` reads it. */
function DuringBound(bound: TermJson): TermJson {
  const time: TermJson = [
    TermType.EPOCH_TIME,
    [[TermType.DIV, [bound, MILLISECONDS_PER_SECOND]]],
  ];
  if (Array.isArray(bound)) {
    return [
      TermType.BRANCH,
      [[TermType.EQ, [[TermType.TYPE_OF, [bound]], "NUMBER"]], time, bound],
    ];
  }
  return Number.isFinite(bound) ? time : bound;
}

/** ReQL merges nested objects into each other, where the contract has each field of `other` replace the whole field. */
export function ShallowMerge(value: TermJson, other: TermJson): TermJson {
  return Bound(other, (incoming) => [
    TermType.MERGE,
    [
      [
        TermType.WITHOUT,
        [value, [TermType.ARGS, [[TermType.KEYS, [incoming]]]]],
      ],
      incoming,
    ],
  ]);
}

const ROW_IDENTITY_FIELDS = new Set([PRIMARY_KEY_FIELD, TENANT_ID_FIELD]);

/**
 * The term `document` with null for each field it sets to undefined, which JSON leaves out and the
 * server then keeps. The key and the instance of a row are left out still, since no write clears them.
 */
export function ClearUndefined(document: TermJson): TermJson {
  if (!IsObject(document) || IsList(document)) {
    return document;
  }
  return Object.fromEntries(
    Object.entries(document).map(([field, value]) => [
      field,
      value === undefined && !ROW_IDENTITY_FIELDS.has(field) ? null : value,
    ]),
  );
}

/** ReQL filters keep everything but false and null, where the contract rejects a 0 too. */
function FilterBody(body: TermJson | undefined): TermJson {
  return Bound(body, (result) => [
    TermType.AND,
    [result, [TermType.NE, [result, 0]]],
  ]);
}

/** What `body` makes of `value`, which the server computes once. */
function Bound(
  value: TermJson | undefined,
  body: (bound: TermJson) => TermJson,
): TermJson {
  return [TermType.FUNCALL, [Func(body), value]];
}

function BinaryByte(byte: number): TermJson {
  const data = Buffer.from([byte]).toString("base64");
  return { $reql_type$: "BINARY", data };
}

/** The bytes of `text` that start a codepoint in UTF-8: all but those from 0x80 to 0xBF. */
function CountStartingBytes(text: TermJson): TermJson {
  return Bound([TermType.COERCE_TO, [text, "BINARY"]], (bytes) => {
    const starts = Func((index) => {
      const byte = [TermType.SLICE, [bytes, index, [TermType.ADD, [index, 1]]]];
      return [
        TermType.OR,
        [
          [TermType.LT, [byte, BinaryByte(0x80)]],
          [TermType.GE, [byte, BinaryByte(0xc0)]],
        ],
      ];
    });
    const indexes = [TermType.RANGE, [[TermType.COUNT, [bytes]]]];
    return [TermType.COUNT, [[TermType.FILTER, [indexes, starts]]]];
  });
}

/**
 * The codepoints of `text`. A split by "" is fast, but leaves a combining mark with the character
 * before it, so a text that holds one has its bytes counted instead.
 */
function CountCodepoints(text: TermJson): TermJson {
  const hasMark = [TermType.NE, [[TermType.MATCH, [text, "\\p{M}"]], null]];
  const pieces = [TermType.COUNT, [[TermType.SPLIT, [text, ""]]]];
  return [TermType.BRANCH, [hasMark, CountStartingBytes(text), pieces]];
}

const COMPLEX_STAGE_MAP = new Map<string, StageHandler>([
  ["eq", ComparedWith(TermType.EQ)],
  ["ne", ComparedWith(TermType.NE)],
  [
    "add",
    (expr, ...operands: TermJson[]) => operands.reduce(AddTerm, expr.value),
  ],
  [
    "date_during",
    (expr, ...bounds: TermJson[]) => [
      TermType.DURING,
      [expr.value, ...bounds.map(DuringBound)],
    ],
  ],
  [
    "arg",
    (expr, num: number) => {
      const provider = expr.context.args[num];
      assert(provider, "Unknown arg used");
      return provider([{ stage: "arg", args: [num] }]);
    },
  ],
  ["constant", (_expr, constant: TermJson) => constant],
  [
    "date_with_timezone",
    (expr, timezone: TermJson) => [
      TermType.IN_TIMEZONE,
      [expr.value, timezone],
    ],
  ],
  ["str_len", (expr) => Bound(expr.value, CountCodepoints)],
  [
    "str_match",
    (expr, regex: TermJson) =>
      Bound(expr.value, (value) => [
        TermType.BRANCH,
        [
          [TermType.EQ, [[TermType.TYPE_OF, [value]], "STRING"]],
          [TermType.NE, [[TermType.MATCH, [value, regex]], null]],
          false,
        ],
      ]),
  ],
  [
    "obj_merge",
    (expr, other: TermJson) => ShallowMerge(expr.value, ClearUndefined(other)),
  ],
  ["arr_index", (expr, key: TermJson) => [TermType.BRACKET, [expr.value, key]]],
  [
    "arr_slice",
    (expr, start: TermJson, end?: TermJson) => {
      if (end !== undefined) {
        return [TermType.SLICE, [expr.value, start, end]];
      }
      return [TermType.SLICE, [expr.value, start]];
    },
  ],
  [
    "obj_index",
    (expr, key: TermJson, def?: TermJson) => {
      const bracket: TermJson = [TermType.BRACKET, [expr.value, key]];
      if (def !== undefined) {
        return [TermType.DEFAULT, [bracket, def]];
      }
      return bracket;
    },
  ],
]);

type FuncStageHandler = (
  expr: ExpressionBuilder,
  stage: QueryStage,
) => TermJson;

/**
 * A text with every character a pattern gives a meaning to escaped, after an optional `(?i)`. The
 * server refuses a longer one only past 58,000 characters.
 */
const LITERAL_PATTERN =
  /^(\(\?i\))?([^\\^$.*+?()[\]{}|]|\\[\\^$.*+?()[\]{}|/-]){0,1000}$/u;

/**
 * Whether `stage` searches for a literal text, which the server answers for a value of any type:
 * the `str_match` handler answers false for a value that is no text, and the pattern is valid.
 */
export function IsLiteralMatch(stage: QueryStage | undefined): boolean {
  return (
    IsQueryStage(stage, "str_match") &&
    IsText(stage.args[0]) &&
    LITERAL_PATTERN.test(stage.args[0])
  );
}

const FUNC_STAGE_MAP = new Map<string, FuncStageHandler>([
  [
    "str_split",
    (expr, stage) => {
      const { options } = StageNamed(stage, "str_split");
      const sep = options?.separator ?? " ";
      const result: TermJson = [TermType.SPLIT, [expr.value, sep]];
      if (options?.maxSplits) {
        return [TermType.SLICE, [result, 0, options.maxSplits]];
      }
      return result;
    },
  ],
  [
    "obj_has",
    (expr, stage) => {
      const [fields] = StageNamed(stage, "obj_has").args;
      return [TermType.CONTAINS, [[TermType.KEYS, [expr.value]], ...fields]];
    },
  ],
  [
    "arr_filter",
    (expr, stage) => {
      const [func] = StageNamed(stage, "arr_filter").args;
      return [
        TermType.FILTER,
        [
          expr.value,
          Func((row) => FilterBody(DecodeFunction(func, expr.context, [row]))),
        ],
      ];
    },
  ],
  [
    "arr_map",
    (expr, stage) => {
      const [func] = StageNamed(stage, "arr_map").args;
      return [
        TermType.MAP,
        [expr.value, Func((row) => DecodeFunction(func, expr.context, [row]))],
      ];
    },
  ],
]);

function decodeExpression(
  stages: QueryStage[],
  context: DecodingContext,
): TermJson {
  const builder: ExpressionBuilder = {
    value: [TermType.IMPLICIT_VAR],
    context,
  };

  for (const stage of stages) {
    const funcHandler = FUNC_STAGE_MAP.get(stage.stage);
    if (funcHandler) {
      builder.value = funcHandler(builder, stage);
      continue;
    }
    const decodedArgs = stage.args.map((arg) => DecodeOperand(arg, context));
    const simpleType = SIMPLE_STAGE_MAP.get(stage.stage);
    if (simpleType !== undefined) {
      builder.value = [simpleType, [builder.value, ...decodedArgs]];
      continue;
    }
    const complexHandler = COMPLEX_STAGE_MAP.get(stage.stage);
    if (complexHandler) {
      builder.value = complexHandler(builder, ...decodedArgs);
      continue;
    }
    throw new Error(`Unimplemented expression stage: ${stage.stage}`);
  }

  return builder.value;
}

export function DecodeValue(
  value: NonNullable<Value<unknown>> | null,
  context: DecodingContext,
): TermJson {
  if (IsValueProxy(value)) {
    return decodeExpression(value.build(), context);
  }

  if (IsQuery(value)) {
    return decodeSubquery(value.build(), context);
  }

  if (IsObject(value)) {
    if (Array.isArray(value)) {
      return [
        TermType.MAKE_ARRAY,
        value.map((val) => DecodeOperand(val, context)),
      ];
    }
    if (value instanceof Date) {
      return dateToReql(value);
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, val]) => [
        key,
        DecodeOperand(val, context),
      ]),
    );
  }

  return value;
}

/** A value a stage may leave out, as {@link DecodeValue} reads it: an absent one stays `undefined`. */
export function DecodeOperand(
  value: Value<unknown>,
  context: DecodingContext,
): TermJson | undefined {
  return value === undefined ? undefined : DecodeValue(value, context);
}

function dateToReql(date: Date): TermJson {
  const timeZone = date.getTimezoneOffset();
  const minutes = Math.abs(timeZone);
  return {
    $reql_type$: "TIME",
    epoch_time: +date / 1000,
    timezone: `${timeZone <= 0 ? "+" : "-"}${Math.floor(minutes / 60)
      .toFixed(0)
      .padStart(2, "0")}:${(minutes % 60).toFixed(0).padStart(2, "0")}`,
  };
}

function decodeSubquery(
  stages: QueryStage[],
  context: DecodingContext,
): TermJson {
  if (stages[0]?.stage === "arg") {
    const num = stages[0].args[0];
    const provider = context.args[num];
    assert(provider, "Unknown arg used");
    return provider(stages);
  }
  return context.subQuery(stages).buildTerm();
}

export function DecodeFunction(
  func: QueryStage<"func">,
  context: DecodingContext,
  argTerms: TermJson[],
): TermJson | undefined {
  const [argNumbers] = func.args;
  const bindings = Object.fromEntries(
    argNumbers.map((num, index) => [num, () => argTerms[index]]),
  );
  return context.withArgs(bindings, () => DecodeOperand(func.args[1], context));
}
