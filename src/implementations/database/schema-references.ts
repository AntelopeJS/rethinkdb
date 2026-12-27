import {
  IsQueryStage,
  IsStagedObject,
} from "@antelopejs/interface-database/common";

import { WaitForSchemaReady } from "./schema";
import { IsList, IsObject, type QueryStage } from "./utils";

/** Adds to `schemas` the id of each schema that `stages`, and the queries nested in them, read. */
function CollectSchemas(stages: QueryStage[], schemas: Set<string>) {
  const [root] = stages;
  if (IsQueryStage(root, "schema")) {
    schemas.add(root.options.id);
  }
  for (const stage of stages) {
    CollectNested(stage.args, schemas);
  }
}

/** What a stage holds as an argument, or a part of one. */
type Operand = QueryStage["args"][number] | QueryStage["args"];

function CollectNested(operand: Operand, schemas: Set<string>) {
  if (IsStagedObject(operand)) {
    CollectSchemas(operand.build(), schemas);
  } else if (IsList(operand)) {
    operand.forEach((item) => CollectNested(item, schemas));
  } else if (IsObject(operand)) {
    CollectNested(Object.values(operand), schemas);
  }
}

/**
 * Waits until every schema that `stages` read is ready, those of a nested query included: decoding
 * a query is synchronous, and reads what the registration of each schema prepared.
 */
export async function WaitForSchemasOf(stages: QueryStage[]): Promise<void> {
  const schemas = new Set<string>();
  CollectSchemas(stages, schemas);
  await Promise.all([...schemas].map(WaitForSchemaReady));
}
