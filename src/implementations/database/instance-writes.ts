import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import { IsQuery, IsValueProxy } from "@antelopejs/interface-database";
import type { WriteDocument } from "@antelopejs/interface-database/common";

import { executeTermJson } from "../../connection";
import { IsWriteResult, validateWriteResult } from "../../write-result";
import {
  allocateArgNumber,
  IsList,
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
    ["update", [TermType.MERGE, [old, incoming]]],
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
  table: TermJson,
  value: TermJson,
  options: { conflict?: TermJson },
  documents: WriteDocument[],
) {
  const result: unknown = await executeTermJson([
    TermType.INSERT,
    [table, value],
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
  table: TermJson,
  documents: TermJson,
  options: { conflict?: TermJson },
): Promise<string[]> {
  const insert: TermJson = [
    TermType.INSERT,
    [table, documents],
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
  const answer: unknown = await executeTermJson([
    TermType.FUNCALL,
    [[TermType.FUNC, [[TermType.MAKE_ARRAY, [resultId]], body]], insert],
  ]);
  const [written, stringKeys] = IsList(answer) ? answer : [];
  validateWriteResult(insert, IsWriteResult(written) ? written : undefined);
  return IsTextList(stringKeys) ? stringKeys : [];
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
