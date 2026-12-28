import { CROSS_INSTANCE } from "@antelopejs/interface-database/schema";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import { TermType } from "rethinkdb-ts/lib/proto/enums";

import { HasCrossInstanceIndex, IndexesOwnField } from "./schema";
import {
  type DecodingContext,
  IsTextList,
  type QueryStage,
  StageNamed,
} from "./utils";

/**
 * The rows a lookup into `table.pluck(...)` matches, read by an index as a lookup into the whole
 * table reads them, then plucked. After a stage `otherKey` names a field, so undefined unless
 * `stages` hold only a `pluck` of field names that keeps `otherKey`, and an index of their scope
 * holds the values of that field.
 */
export function PluckedLookup(
  stages: QueryStage[],
  otherKey: string,
  local: TermJson,
  context: DecodingContext,
): TermJson | undefined {
  const tableStages = stages.slice(0, 3);
  const [pluck, ...laterStages] = stages.slice(3);
  if (pluck?.stage !== "pluck" || laterStages.length > 0) {
    return undefined;
  }
  const [fields] = StageNamed(pluck, "pluck").args;
  const schemaId = StageNamed(stages[0], "schema").options.id;
  const instanceId = StageNamed(stages[1], "instance").options.id;
  const tableName = StageNamed(stages[2], "table").options.id;
  const isFieldIndexed =
    IsTextList(fields) &&
    fields.includes(otherKey) &&
    IndexesOwnField(schemaId, tableName, otherKey) &&
    (instanceId !== CROSS_INSTANCE ||
      HasCrossInstanceIndex(schemaId, tableName, otherKey));
  if (!isFieldIndexed) {
    return undefined;
  }
  const rows = context.subQuery(tableStages).indexedLookup(otherKey, local);
  return rows && [TermType.PLUCK, [rows, ...fields]];
}
