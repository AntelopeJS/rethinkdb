import {
  IsQueryStage,
  IsStagedObject,
} from "@antelopejs/interface-database/common";

import { IsExternal } from "../../config";
import { LearnInstance, WaitForSchemaReady } from "./schema";
import { IsList, IsObject, IsText, type QueryStage } from "./utils";

/** The named instances a query reads, by schema id. */
type References = Map<string, Set<string>>;

/** Adds to `schemas` each schema that `stages`, and the queries nested in them, read. */
function CollectSchemas(stages: QueryStage[], schemas: References) {
  const [root, scope] = stages;
  if (IsQueryStage(root, "schema")) {
    const instances = schemas.get(root.options.id) ?? new Set();
    schemas.set(root.options.id, instances);
    if (IsQueryStage(scope, "instance") && IsText(scope.options.id)) {
      instances.add(scope.options.id);
    }
  }
  for (const stage of stages) {
    CollectNested(stage.args, schemas);
  }
}

/** What a stage holds as an argument, or a part of one. */
type Operand = QueryStage["args"][number] | QueryStage["args"];

function CollectNested(operand: Operand, schemas: References) {
  if (IsStagedObject(operand)) {
    CollectSchemas(operand.build(), schemas);
  } else if (IsList(operand)) {
    operand.forEach((item) => CollectNested(item, schemas));
  } else if (IsObject(operand)) {
    CollectNested(Object.values(operand), schemas);
  }
}

async function Prepare(schemaId: string, instances: Set<string>) {
  await WaitForSchemaReady(schemaId);
  if (!IsExternal()) {
    await Promise.all(
      [...instances].map((instance) => LearnInstance(schemaId, instance)),
    );
  }
}

/**
 * Waits until every schema that `stages` read is ready and its instances known, those of a nested
 * query included: decoding a query is synchronous, and reads what this prepared.
 */
export async function WaitForSchemasOf(stages: QueryStage[]): Promise<void> {
  const schemas: References = new Map();
  CollectSchemas(stages, schemas);
  await Promise.all(
    [...schemas].map(([schemaId, instances]) => Prepare(schemaId, instances)),
  );
}
