import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";

import { IsWriteResult, validateWriteResult } from "../../write-result";
import { Func } from "./external-read";
import { ExecuteWrite, type WriteTarget } from "./schema";
import { PRIMARY_KEY_FIELD, TENANT_ID_FIELD } from "./utils";

/**
 * Replaces each row of `target` by `document`, a term, in the same instance and under the row's own
 * key, and answers how many changed. The server refuses a query inside the function of a
 * replace, so it evaluates `document` first.
 */
export async function ReplaceRows(
  target: WriteTarget & { tenantId: string },
  document: TermJson,
): Promise<number> {
  const replaceBy = (value: TermJson): TermJson => {
    const withKeys = Func((row) => [
      TermType.MERGE,
      [
        value,
        {
          [PRIMARY_KEY_FIELD]: [TermType.BRACKET, [row, PRIMARY_KEY_FIELD]],
          [TENANT_ID_FIELD]: target.tenantId,
        },
      ],
    ]);
    return [TermType.REPLACE, [target.rows, withKeys]];
  };
  const result: unknown = await ExecuteWrite(target, [
    TermType.FUNCALL,
    [Func(replaceBy), document],
  ]);
  const written = IsWriteResult(result) ? result : undefined;
  validateWriteResult(replaceBy(document), written);
  return written?.replaced ?? 0;
}
