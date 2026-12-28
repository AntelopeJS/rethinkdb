import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";

import { executeTermJson } from "../../connection";
import { IsWriteResult, validateWriteResult } from "../../write-result";
import { Func } from "./external-read";
import { PRIMARY_KEY_FIELD, TENANT_ID_FIELD } from "./utils";

/**
 * Replaces each row of `target` by `document`, a term, in the instance `tenantId` and under the
 * row's own key, and answers how many changed. The server refuses a query inside the function of a
 * replace, so it evaluates `document` first.
 */
export async function ReplaceRows(
  target: TermJson,
  document: TermJson,
  tenantId: string,
): Promise<number> {
  const replaceBy = (value: TermJson): TermJson => {
    const withKeys = Func((row) => [
      TermType.MERGE,
      [
        value,
        {
          [PRIMARY_KEY_FIELD]: [TermType.BRACKET, [row, PRIMARY_KEY_FIELD]],
          [TENANT_ID_FIELD]: tenantId,
        },
      ],
    ]);
    return [TermType.REPLACE, [target, withKeys]];
  };
  const result: unknown = await executeTermJson([
    TermType.FUNCALL,
    [Func(replaceBy), document],
  ]);
  const written = IsWriteResult(result) ? result : undefined;
  validateWriteResult(replaceBy(document), written);
  return written?.replaced ?? 0;
}
