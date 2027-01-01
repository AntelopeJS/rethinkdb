import assert from "node:assert";
import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import {
  IsQueryStage,
  type QueryStage,
  type QueryStageName,
} from "@antelopejs/interface-database/common";

export const TENANT_ID_FIELD = "tenant_id";
export const PRIMARY_KEY_FIELD = "_id";
export const INSTANCE_REGISTRY_TABLE = "__instances__";
export const INSTANCE_REGISTRY_FIELD = "instance_id";

export type { QueryStage };

/** The stage a handler registered under `name` runs for, typed by that name. */
export function StageNamed<Name extends QueryStageName>(
  stage: QueryStage | undefined,
  name: Name,
): Extract<QueryStage, { stage: Name }> {
  assert(IsQueryStage(stage, name), `Expected a ${name} stage`);
  return stage;
}

export type ArgumentProvider = (subQuery: QueryStage[]) => TermJson;

/** Whether `value` is a non-null object, arrays included. */
export function IsObject(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

/** Whether `value` is a primitive string. */
export function IsText(value: unknown): value is string {
  return typeof value === "string";
}

/** Whether `value` is a primitive number. */
export function IsNumber(value: unknown): value is number {
  return typeof value === "number";
}

export type Constant = string | number | boolean | Date | null | undefined;

/** Whether `value` is a literal the server compares with a value of any type. */
export function isConstant(value: unknown): value is Constant {
  return (
    value === undefined ||
    value === null ||
    typeof value === "boolean" ||
    IsText(value) ||
    IsNumber(value) ||
    (value instanceof Date && !Number.isNaN(value.getTime()))
  );
}

/** Whether `value` is a list. */
export function IsList(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

/** Whether `value` is a term: null, a primitive string, number or boolean, or an object. */
export function IsTermJson(value: unknown): value is TermJson {
  return (
    value === null ||
    ["string", "number", "boolean", "object"].includes(typeof value)
  );
}

/** Whether `value` is a list of primitive strings. */
export function IsTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(IsText);
}

/** A term reading `path` in `row`. Each dot steps into a nested object, so `"a.b"` reads `b` inside `a`. */
export function ReadPath(row: TermJson, path: string): TermJson {
  return path
    .split(".")
    .reduce<TermJson>((term, key) => [TermType.BRACKET, [term, key]], row);
}

/** A term answering whether `value` is a list. */
export function IsListTerm(value: TermJson): TermJson {
  return [TermType.EQ, [[TermType.TYPE_OF, [value]], "ARRAY"]];
}

/** A term answering whether `value`'s ReQL type is one of `types`. */
export function IsOfType(value: TermJson, types: string[]): TermJson {
  return [
    TermType.CONTAINS,
    [
      [TermType.MAKE_ARRAY, types],
      [TermType.TYPE_OF, [value]],
    ],
  ];
}

/** Whether `term` reads a whole table. */
export function IsTableTerm(term: TermJson): boolean {
  return Array.isArray(term) && term[0] === TermType.TABLE;
}

/** The most bytes of a text the server stores as a primary key. */
export const PRIMARY_KEY_BYTES = 127;

/** Whether the server takes `text` as a primary key; it refuses a whole read by one it does not. */
export function IsPrimaryKeyText(text: string): boolean {
  return (
    Buffer.byteLength(text) <= PRIMARY_KEY_BYTES &&
    !/[\0\p{Surrogate}]/u.test(text)
  );
}

/** The keys a lookup's local field holds: each element of a list, or the field itself. */
export function LookupKeys(local: TermJson): TermJson {
  return [
    TermType.BRANCH,
    [IsListTerm(local), local, [TermType.MAKE_ARRAY, [local]]],
  ];
}

/** `keys` without the repeated ones: a `getAll` answers a row again for each. */
export function DistinctKeys(keys: TermJson[]): TermJson[] {
  return [...new Map(keys.map((key) => [JSON.stringify(key), key])).values()];
}

/** A `getAll` term reading every key of `keys`, a term answering a list. */
export function GetAllKeys(
  source: TermJson,
  keys: TermJson,
  options?: { index: string },
): TermJson {
  const args: TermJson = [source, [TermType.ARGS, [keys]]];
  return options ? [TermType.GET_ALL, args, options] : [TermType.GET_ALL, args];
}

let nextArgNumber = 0;
export function allocateArgNumber() {
  return nextArgNumber++;
}

/** A one-argument ReQL function whose body is built from its argument. */
export function Func(
  body: (argument: TermJson) => TermJson | undefined,
): TermJson {
  const argId = allocateArgNumber();
  return [
    TermType.FUNC,
    [[TermType.MAKE_ARRAY, [argId]], body([TermType.VAR, [argId]])],
  ];
}

/** A query nested in another: the right side of a union, join or lookup, or a query in a value. */
export interface SubQuery {
  buildTerm(): TermJson;
  externalLookup(otherKey: string, local: TermJson): TermJson | undefined;
  indexedLookup(otherKey: string, local: TermJson): TermJson | undefined;
}

/** Decodes the stages of a query nested in what `context` decodes. */
export type SubQueryDecoder = (
  stages: QueryStage[],
  context: DecodingContext,
) => SubQuery;

export class DecodingContext {
  public args: Record<number, ArgumentProvider> = {};

  /**
   * @param decodeSubQuery decodes each query nested in what this context decodes
   * @param isUnionSide whether this context decodes the right side of a union
   */
  public constructor(
    private readonly decodeSubQuery: SubQueryDecoder,
    public readonly isUnionSide = false,
  ) {}

  /** The query `stages` record, decoded in this context. */
  public subQuery(stages: QueryStage[]): SubQuery {
    return this.decodeSubQuery(stages, this);
  }

  /** The query `stages` record, decoded in this context as the right side of a union. */
  public unionSide(stages: QueryStage[]): SubQuery {
    const side = new DecodingContext(this.decodeSubQuery, true);
    side.args = this.args;
    return side.subQuery(stages);
  }

  /** A context that binds no argument and decodes nested queries as this one does. */
  public unbound(): DecodingContext {
    return new DecodingContext(this.decodeSubQuery);
  }

  /** Runs `body` with `bindings` added to this context's arguments, then restores the previous ones. */
  public withArgs<T>(
    bindings: Record<number, ArgumentProvider>,
    body: () => T,
  ): T {
    const previous = this.args;
    this.args = { ...previous, ...bindings };
    try {
      return body();
    } finally {
      this.args = previous;
    }
  }
}
