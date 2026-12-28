import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import { IsValueProxy } from "@antelopejs/interface-database";
import { IsQueryStage } from "@antelopejs/interface-database/common";

import { DecodeFunction } from "./expression";
import {
  allocateArgNumber,
  type DecodingContext,
  IsList,
  IsNumber,
  IsObject,
  IsTermJson,
  IsText,
  type QueryStage,
} from "./utils";
import {
  type DeclaredKind,
  type ExternalTable,
  type FieldDescriptor,
  type KeyClass,
  READ_TYPES,
} from "./external-descriptor";

/** A number as the server or JavaScript prints it, one far from 1 with an exponent. */
const NUMBER_TEXT = /^-?(0|[1-9]\d*)(\.\d+)?(e[+-]?\d+)?$/;
const TIMEZONE = /^[+-]\d{2}:\d{2}$/;
const ID_FIELD = "_id";
const ARRAY_TYPE = "ARRAY";
/** The stages the server answers for values of any type. */
const SAFE_STAGES = new Set([
  "default",
  "eq",
  "ne",
  "cmp_gt",
  "cmp_ge",
  "cmp_lt",
  "cmp_le",
  "and",
  "or",
  "not",
]);
/**
 * A text with every character a pattern gives a meaning to escaped, after an optional `(?i)`. The
 * server refuses a longer one only past 58,000 characters.
 */
const LITERAL_PATTERN =
  /^(\(\?i\))?([^\\^$.*+?()[\]{}|]|\\[\\^$.*+?()[\]{}|/-]){0,1000}$/u;

/** A one-argument ReQL function whose body is built from its argument. */
export function Func(body: (argument: TermJson) => TermJson): TermJson {
  const argId = allocateArgNumber();
  return [
    TermType.FUNC,
    [[TermType.MAKE_ARRAY, [argId]], body([TermType.VAR, [argId]])],
  ];
}

function Field(row: TermJson, field: string): TermJson {
  return [TermType.DEFAULT, [[TermType.BRACKET, [row, field]], null]];
}

function Typed(value: TermJson, type: string | undefined): TermJson {
  return type === undefined
    ? value
    : [
        TermType.BRANCH,
        [[TermType.EQ, [[TermType.TYPE_OF, [value]], type]], value, null],
      ];
}

function ReadValue(
  kind: DeclaredKind,
  value: TermJson,
  element?: DeclaredKind,
): TermJson {
  if (kind !== "array" || !element) {
    return Typed(value, READ_TYPES[kind]);
  }
  return [
    TermType.BRANCH,
    [
      [TermType.EQ, [[TermType.TYPE_OF, [value]], ARRAY_TYPE]],
      [TermType.MAP, [value, Func((item) => ReadValue(element, item))]],
      null,
    ],
  ];
}

/** The expression a declared field reads as, from a row. */
export function ReadField(
  row: TermJson,
  descriptor: FieldDescriptor,
): TermJson {
  return ReadValue(
    descriptor.kind,
    Field(row, descriptor.field),
    descriptor.element,
  );
}

const KEY_RENDERINGS: Record<KeyClass, (key: TermJson) => TermJson> = {
  string: (key) => key,
  number: (key) => [TermType.COERCE_TO, [key, "STRING"]],
  array: (key) => [TermType.TO_JSON_STRING, [key]],
};

/**
 * The row a declaration reads, from a stored row: `_id` rendered from the primary key, each
 * declared field as its kind or null, and every undeclared field dropped.
 */
export function NormalizedRow(table: ExternalTable, row: TermJson) {
  const normalized: Record<string, TermJson> = {};
  if (table.key) {
    normalized[ID_FIELD] = KEY_RENDERINGS[table.key]([
      TermType.BRACKET,
      [row, table.primaryKey],
    ]);
  }
  for (const descriptor of Object.values(table.fields)) {
    normalized[descriptor.field] = ReadField(row, descriptor);
  }
  return normalized;
}

/** Normalizes a selection: each row of a stream, or the one row of a `get`, null kept. */
export function Normalized(
  table: ExternalTable,
  term: TermJson,
  singleElement: boolean,
): TermJson {
  const normalize = Func((row) => NormalizedRow(table, row));
  if (!singleElement) {
    return [TermType.MAP, [term, normalize]];
  }
  return [
    TermType.FUNCALL,
    [
      Func((row) => [
        TermType.BRANCH,
        [[TermType.EQ, [row, null]], null, NormalizedRow(table, row)],
      ]),
      term,
    ],
  ];
}

function IsVar(term: TermJson, argId: number): boolean {
  return (
    IsList(term) &&
    term[0] === TermType.VAR &&
    IsList(term[1]) &&
    term[1][0] === argId
  );
}

/** Whether `term` uses the row bound to `argId` only to read fields of `row`, which it adds to `named`. */
function ReadsOnlyFields(
  term: TermJson,
  argId: number,
  row: Record<string, TermJson>,
  named: Set<string>,
): boolean {
  if (!IsObject(term)) {
    return true;
  }
  if (IsVar(term, argId)) {
    return false;
  }
  const parts: unknown[] = Object.values(term);
  const [type, args] = parts;
  const [source, field] = IsList(args) ? args : [];
  const isField =
    type === TermType.BRACKET &&
    IsTermJson(source) &&
    IsVar(source, argId) &&
    IsText(field) &&
    Object.hasOwn(row, field);
  if (isField) {
    named.add(field);
    return true;
  }
  return parts.every(
    (part) => IsTermJson(part) && ReadsOnlyFields(part, argId, row, named),
  );
}

/**
 * The function of a filter as a predicate on a stored row: it receives only the fields it names,
 * normalized, so each is read once. Undefined when it uses the row for anything but its declared
 * fields, and so needs all of it.
 */
export function StoredRowPredicate(
  table: ExternalTable,
  func: QueryStage<"func">,
  context: DecodingContext,
): TermJson | undefined {
  const storedId = allocateArgNumber();
  const argId = allocateArgNumber();
  const row = NormalizedRow(table, [TermType.VAR, [storedId]]);
  const body = DecodeFunction(func, context, [[TermType.VAR, [argId]]]);
  const named = new Set<string>();
  if (body === undefined || !ReadsOnlyFields(body, argId, row, named)) {
    return undefined;
  }
  const fields = Object.fromEntries(
    [...named].map((name) => [name, row[name]]),
  );
  const predicate = [TermType.FUNC, [[TermType.MAKE_ARRAY, [argId]], body]];
  return [
    TermType.FUNC,
    [
      [TermType.MAKE_ARRAY, [storedId]],
      [TermType.FUNCALL, [predicate, fields]],
    ],
  ];
}

type Constant = string | number | boolean | Date | null | undefined;
type Operand = QueryStage["args"][number];

/** Whether `value` is a literal the server compares with a value of any type. */
function isConstant(value: Operand): value is Constant {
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
 * Whether the server answers `value` for every stored row the argument `row` stands for: it is a
 * constant, or a field whose declaration names a type, compared with such values, matched as a text
 * with a literal pattern, and combined with `and`, `or` and `not`. Any other shape may fail on a row.
 */
function cannotFail(
  table: ExternalTable,
  value: Operand,
  row: number,
): boolean {
  if (!IsValueProxy(value)) {
    return isConstant(value);
  }
  const [source, read, ...rest] = value.build();
  if (!IsQueryStage(source, "arg") || !IsQueryStage(read, "obj_index")) {
    return false;
  }
  const [field, fallback] = read.args;
  if (source.args[0] !== row || !IsText(field)) {
    return false;
  }
  const kind = field === ID_FIELD ? "string" : table.fields[field]?.kind;
  return (
    kind !== undefined &&
    kind !== "any" &&
    isConstant(fallback) &&
    rest.every((stage) =>
      IsQueryStage(stage, "str_match")
        ? kind === "string" &&
          IsText(stage.args[0]) &&
          LITERAL_PATTERN.test(stage.args[0])
        : SAFE_STAGES.has(stage.stage) &&
          stage.args.every((operand) => cannotFail(table, operand, row)),
    )
  );
}

/** The {@link StoredRowPredicate} of a filter that can fail on no row; undefined when it may. */
export function SafeRowPredicate(
  table: ExternalTable,
  func: QueryStage<"func">,
  context: DecodingContext,
): TermJson | undefined {
  const [[row], body] = func.args;
  return cannotFail(table, body, row)
    ? StoredRowPredicate(table, func, context)
    : undefined;
}

/** A key's stored data, or whatever a text or a payload claims it to be. */
export type KeyData =
  | string
  | number
  | boolean
  | null
  | undefined
  | Date
  | readonly KeyData[]
  | { [field: string]: KeyData };

/** Whether `value` is key data: a primitive, null, undefined, a date, or a list or object of key data. */
function IsKeyData(value: unknown): value is KeyData {
  if (IsList(value)) {
    return value.every(IsKeyData);
  }
  if (value instanceof Date) {
    return true;
  }
  if (IsObject(value)) {
    return Object.values(value).every(IsKeyData);
  }
  return (
    value === null ||
    ["string", "number", "boolean", "undefined"].includes(typeof value)
  );
}

/**
 * A key's data as a term: each array, at any depth, built as one, so no part of it is ever read as
 * a term of its own; undefined for anything a key cannot hold.
 */
export function KeyDataTerm(value: KeyData): TermJson | undefined {
  if (value instanceof Date) {
    return TimeOf(value);
  }
  if (Array.isArray(value)) {
    const elements = value.map(KeyDataTerm);
    return elements.every((element) => element !== undefined)
      ? [TermType.MAKE_ARRAY, elements]
      : undefined;
  }
  if (IsText(value) || IsNumber(value) || value === true || value === false) {
    return value;
  }
  return RenderedTime(value);
}

/** A date as the server stores it, in UTC. */
export function TimeOf(date: Date): TermJson {
  return {
    $reql_type$: "TIME",
    epoch_time: date.getTime() / 1000,
    timezone: "+00:00",
  };
}

/** The time a rendered key holds: an object of exactly the three members the server writes, each of its type. */
function RenderedTime(value: KeyData): TermJson | undefined {
  const isTime =
    IsObject(value) &&
    Object.keys(value).length === 3 &&
    "$reql_type$" in value &&
    value.$reql_type$ === "TIME" &&
    "epoch_time" in value &&
    IsNumber(value.epoch_time) &&
    "timezone" in value &&
    IsText(value.timezone) &&
    TIMEZONE.test(value.timezone);
  return isTime ? { ...value } : undefined;
}

function ParseArrayKey(text: string): TermJson {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) && IsKeyData(parsed)
      ? (KeyDataTerm(parsed) ?? text)
      : text;
  } catch {
    return text;
  }
}

/**
 * The primary key a rendered key addresses. Text that does not parse as the key's type stays
 * text, which no key of another type equals: `get` answers not found.
 */
export function KeyValue(key: KeyClass, text: string): TermJson {
  if (key === "number") {
    const number = Number(text);
    return NUMBER_TEXT.test(text) && Number.isFinite(number) ? number : text;
  }
  return key === "array" ? ParseArrayKey(text) : text;
}

/** A runtime key converted on the server the same way, leaving it as it was when it does not parse. */
export function KeyExpression(key: KeyClass, value: TermJson): TermJson {
  if (key === "string") {
    return value;
  }
  const to =
    key === "number"
      ? [TermType.COERCE_TO, [value, "NUMBER"]]
      : [TermType.JSON, [value]];
  return [
    TermType.BRANCH,
    [
      [TermType.EQ, [[TermType.TYPE_OF, [value]], "STRING"]],
      [TermType.DEFAULT, [to, value]],
      value,
    ],
  ];
}
