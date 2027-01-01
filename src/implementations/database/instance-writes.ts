import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import { IsQuery, IsValueProxy } from "@antelopejs/interface-database";
import type { WriteDocument } from "@antelopejs/interface-database/common";

import { IsWriteResult, validateWriteResult } from "../../write-result";
import { ShallowMerge } from "./expression";
import { ExecuteWrite, type WriteTarget } from "./schema";
import {
  allocateArgNumber,
  Func,
  IsList,
  IsObject,
  IsTermJson,
  IsTextList,
  PRIMARY_KEY_FIELD,
  TENANT_ID_FIELD,
} from "./utils";

/**
 * The `conflict` option of an insert into the instance `tenantId`: `mode` onto a row of that
 * instance or of none, and a duplicate primary key onto a row of another instance.
 */
export function ConflictWithin(
  tenantId: string,
  mode: "update" | "replace",
): TermJson {
  const [oldId, newId] = [allocateArgNumber(), allocateArgNumber()];
  const old: TermJson = [TermType.VAR, [oldId]];
  const incoming: TermJson = [TermType.VAR, [newId]];
  const written = new Map<string, TermJson>([
    ["update", ShallowMerge(old, incoming)],
    ["replace", incoming],
  ]).get(mode);
  if (written === undefined) {
    return mode;
  }
  const owner: TermJson = [
    TermType.DEFAULT,
    [[TermType.BRACKET, [old, TENANT_ID_FIELD]], tenantId],
  ];
  const body: TermJson = [
    TermType.BRANCH,
    [
      [TermType.EQ, [owner, tenantId]],
      written,
      [TermType.ERROR, ["Duplicate primary key"]],
    ],
  ];
  return [
    TermType.FUNC,
    [[TermType.MAKE_ARRAY, [allocateArgNumber(), oldId, newId]], body],
  ];
}

/** Whether only the server knows how many `documents` there are, or the `_id` of one: it, or its `_id`, is an expression or a query. */
export function HasComputedKeys(documents: WriteDocument[]): boolean {
  return documents.some((document) =>
    [document, document[PRIMARY_KEY_FIELD]].some(
      (value) => IsValueProxy(value) || IsQuery(value),
    ),
  );
}

/** Inserts `value`, the term of `documents`, and answers the key of each: its `_id`, or the one the server generated. */
export async function InsertGiven(
  target: WriteTarget,
  value: TermJson,
  options: { conflict?: TermJson },
  documents: WriteDocument[],
) {
  const result: unknown = await ExecuteWrite(target, [
    TermType.INSERT,
    [target.rows, value],
    options,
  ]);
  const generatedKeys = IsWriteResult(result)
    ? (result.generated_keys ?? [])
    : [];
  let generatedIndex = 0;
  return documents.map(
    (document) =>
      document[PRIMARY_KEY_FIELD] ?? generatedKeys[generatedIndex++],
  );
}

/**
 * Inserts `documents`, a term, and answers the key of each row in their order. The server names only
 * the keys it generated in the result of an insert, so the keys are read from the changes it returns.
 */
export async function InsertComputed(
  target: WriteTarget,
  documents: TermJson,
  options: { conflict?: TermJson },
): Promise<string[]> {
  const insert: TermJson = [
    TermType.INSERT,
    [target.rows, documents],
    { ...options, return_changes: "always" },
  ];
  const [resultId, changeId] = [allocateArgNumber(), allocateArgNumber()];
  const result: TermJson = [TermType.VAR, [resultId]];
  const stored: TermJson = [
    TermType.BRACKET,
    [[TermType.VAR, [changeId]], "new_val"],
  ];
  const key: TermJson = [
    TermType.DEFAULT,
    [[TermType.BRACKET, [stored, PRIMARY_KEY_FIELD]], null],
  ];
  const keys: TermJson = [
    TermType.MAP,
    [
      [TermType.BRACKET, [result, "changes"]],
      [TermType.FUNC, [[TermType.MAKE_ARRAY, [changeId]], key]],
    ],
  ];
  const body: TermJson = [
    TermType.MAKE_ARRAY,
    [[TermType.WITHOUT, [result, "changes"]], keys],
  ];
  const answer: unknown = await ExecuteWrite(target, [
    TermType.FUNCALL,
    [[TermType.FUNC, [[TermType.MAKE_ARRAY, [resultId]], body]], insert],
  ]);
  const [written, stringKeys] = IsList(answer) ? answer : [];
  validateWriteResult(insert, IsWriteResult(written) ? written : undefined);
  return IsTextList(stringKeys) ? stringKeys : [];
}

const NON_DETERMINISTIC = new Set<unknown>([
  TermType.TABLE,
  TermType.JAVASCRIPT,
  TermType.HTTP,
  TermType.RANDOM,
  TermType.UUID,
]);

/** Whether the server can run `term` inside the function of a `replace`: it reads no table and draws no random value. */
export function IsDeterministic(term: TermJson): boolean {
  if (IsList(term)) {
    const [type, args, options] = term;
    const parts = [...(IsList(args) ? args : []), options ?? null];
    return (
      !NON_DETERMINISTIC.has(type) &&
      parts.every((part) => IsTermJson(part) && IsDeterministic(part))
    );
  }
  return IsObject(term)
    ? Object.values(term).every(
        (value: unknown) => IsTermJson(value) && IsDeterministic(value),
      )
    : true;
}

/**
 * What a write makes of `row`: `written` while the row still meets each of `rechecks`, the
 * predicates its selection read it by; otherwise the row as it is, or null once it was deleted.
 * A write on a selection reads its rows first, so a row another write changed in between would
 * be written on a condition it no longer meets.
 */
export function WhileSelected(
  row: TermJson,
  rechecks: TermJson[],
  written: TermJson,
): TermJson {
  const meets = rechecks.map((predicate): TermJson => [
    TermType.DEFAULT,
    [[TermType.FUNCALL, [predicate, row]], false],
  ]);
  const selected: TermJson = [
    TermType.AND,
    [[TermType.NE, [row, null]], ...meets],
  ];
  return [TermType.BRANCH, [selected, written, row]];
}

/**
 * Updates the rows of `target` that still meet `rechecks` by `changes`, a document or a function
 * of the row, and answers how many changed. ReQL's own `update` merges a nested object into the
 * stored one, where the contract has each named field replaced whole. Null changes leave the row
 * as it is. The server refuses a query inside the function of a `replace`, so it evaluates a
 * document first.
 */
export async function UpdateRows(
  target: WriteTarget,
  changes: TermJson,
  rechecks: TermJson[],
): Promise<number> {
  const replaceBy = (changesOf: (row: TermJson) => TermJson): TermJson => {
    const updated = Func((row) => {
      const apply = Func((given) => [
        TermType.BRANCH,
        [[TermType.EQ, [given, null]], row, ShallowMerge(row, given)],
      ]);
      const applied: TermJson = [TermType.FUNCALL, [apply, changesOf(row)]];
      return WhileSelected(row, rechecks, applied);
    });
    return [TermType.REPLACE, [target.rows, updated]];
  };
  const isFunction = IsList(changes) && changes[0] === TermType.FUNC;
  const result: unknown = await ExecuteWrite(
    target,
    isFunction
      ? replaceBy((row) => [TermType.FUNCALL, [changes, row]])
      : [TermType.FUNCALL, [Func((given) => replaceBy(() => given)), changes]],
  );
  const written = IsWriteResult(result) ? result : undefined;
  validateWriteResult([TermType.REPLACE], written);
  return written?.replaced ?? 0;
}

/** The `changes` of an update less the instance they name, so that each row stays in its own. */
export function WithoutInstance(changes: TermJson): TermJson {
  const argId = allocateArgNumber();
  const given: TermJson = [TermType.VAR, [argId]];
  const kept: TermJson = [
    TermType.BRANCH,
    [
      [TermType.EQ, [given, null]],
      null,
      [TermType.WITHOUT, [given, TENANT_ID_FIELD]],
    ],
  ];
  return [
    TermType.FUNCALL,
    [[TermType.FUNC, [[TermType.MAKE_ARRAY, [argId]], kept]], changes],
  ];
}
