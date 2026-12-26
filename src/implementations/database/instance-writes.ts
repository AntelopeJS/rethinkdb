import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";

import { allocateArgNumber, TENANT_ID_FIELD } from "./utils";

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
