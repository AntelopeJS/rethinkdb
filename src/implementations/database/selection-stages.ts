import {
  UpdatesByFunction,
  type WriteDocument,
} from "@antelopejs/interface-database/common";
import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";

import { ClearUndefined, DecodeFunction, DecodeValue } from "./expression";
import {
  buildIndexPredicate,
  HoldsNull,
  type IndexedRead,
  indexOptions,
} from "./indexes";
import { WithoutInstance } from "./instance-writes";
import { FindIndex } from "./schema";
import type { SelectionQuery } from "./selection";
import {
  allocateArgNumber,
  DistinctKeys,
  type QueryStage,
  StageNamed,
} from "./utils";

type SelectionStageHandler = (query: SelectionQuery, stage: QueryStage) => void;

function updateChanges(query: SelectionQuery, changes: TermJson): TermJson {
  const cleared = ClearUndefined(changes);
  return query.isScopedTenant() ? WithoutInstance(cleared) : cleared;
}

/**
 * The rows `read` selects by `index`, each once. A `multi` index holds a row once per element, so its
 * rows are read again by primary key, except for a change feed, which has to follow the index.
 */
function SelectOnce(
  query: SelectionQuery,
  index: string | undefined,
  read: IndexedRead,
): TermJson {
  const rows = query.selectByIndex(index, read);
  const { schemaId, tableName } = query;
  const definition = index && FindIndex(schemaId, tableName, index);
  const repeatsRows =
    definition &&
    definition.multi &&
    (query.isScopedTenant() || definition.crossInstance) &&
    !query.isChangeStream;
  if (!repeatsRows) {
    return rows;
  }
  const declared = { schemaId, tableName, indexName: index, definition };
  return query.selectInScanOrder(
    rows,
    buildIndexPredicate(declared, read.matches),
  );
}

const SELECTION_STAGES = new Map<string, SelectionStageHandler>([
  [
    "get",
    (query, stage) => {
      const [rawKey] = StageNamed(stage, "get").args;
      const key = DecodeValue(rawKey, query.getContext());
      if (query.external) {
        query.resultType = "selection";
        query.singleElement = true;
        query.setTerm(query.external.get(key));
        return;
      }
      query.setGet(key);
    },
  ],
  [
    "getAll",
    (query, stage) => {
      const {
        args: [rawKeys],
        options,
      } = StageNamed(stage, "getAll");
      query.resultType = "selection";
      const context = query.getContext();
      const keys = Array.isArray(rawKeys)
        ? rawKeys.map((k) => DecodeValue(k, context))
        : [DecodeValue(rawKeys, context)];
      if (query.external) {
        query.setTerm(
          query.external.getAll(query.schemaId, options?.index, keys),
        );
        return;
      }
      const read: IndexedRead = {
        lookup: (source, target) => [
          TermType.GET_ALL,
          [source, ...DistinctKeys(keys).map(target.key)],
          indexOptions(target.index),
        ],
        matches: (value) => [
          TermType.CONTAINS,
          [[TermType.MAKE_ARRAY, keys], value],
        ],
      };
      query.setTerm(SelectOnce(query, options?.index, read));
    },
  ],
  [
    "between",
    (query, stage) => {
      const {
        args: [rawLow, rawHigh],
        options,
      } = StageNamed(stage, "between");
      query.resultType = "selection";
      const low = DecodeValue(rawLow, query.getContext());
      const high = DecodeValue(rawHigh, query.getContext());
      if (query.external) {
        query.setTerm(
          query.external.between(query.schemaId, options?.index, low, high),
        );
        return;
      }
      const read: IndexedRead = {
        lookup: (source, target) => [
          TermType.BETWEEN,
          [source, target.key(low), target.key(high)],
          indexOptions(target.index),
        ],
        matches: (value) => [
          TermType.AND,
          [
            [TermType.GE, [value, low]],
            [TermType.LT, [value, high]],
          ],
        ],
      };
      query.setTerm(
        [low, high].some(HoldsNull)
          ? query.selectByScan(options.index, read)
          : SelectOnce(query, options?.index, read),
      );
    },
  ],
  [
    "insert",
    (query, stage) => {
      const {
        args: [documents],
        options,
      } = StageNamed(stage, "insert");
      query.resultType = "insert";
      const context = query.getContext().unbound();
      const decode = (document: WriteDocument) => {
        const decoded = DecodeValue(document, context);
        return options?.conflict === "update"
          ? ClearUndefined(decoded)
          : decoded;
      };
      query.setNewValue(
        Array.isArray(documents)
          ? [TermType.MAKE_ARRAY, documents.map(decode)]
          : decode(documents),
      );
      query.setConflictMode(options?.conflict);
      query.setInsertRawArgs(documents);
    },
  ],
  [
    "update",
    (query, stage) => {
      const update = StageNamed(stage, "update");
      query.resultType = "update";
      if (UpdatesByFunction(update)) {
        if (query.external) {
          throw query.external.mapperRefusal();
        }
        const [updater] = update.args;
        const argId = allocateArgNumber();
        const docVar: TermJson = [TermType.VAR, [argId]];
        const body = DecodeFunction(updater, query.getContext().unbound(), [
          docVar,
        ]);
        query.setNewValue([
          TermType.FUNC,
          [[TermType.MAKE_ARRAY, [argId]], updateChanges(query, body ?? null)],
        ]);
        return;
      }
      const [document] = update.args;
      if (query.external) {
        query.setInsertRawArgs(document);
        return;
      }
      const changes = DecodeValue(document, query.getContext().unbound());
      query.setNewValue(updateChanges(query, changes));
    },
  ],
  [
    "replace",
    (query, stage) => {
      const [document] = StageNamed(stage, "replace").args;
      query.resultType = "replace";
      query.setInsertRawArgs(document);
      query.setNewValue(DecodeValue(document, query.getContext().unbound()));
    },
  ],
  [
    "delete",
    (query) => {
      query.resultType = "delete";
    },
  ],
]);

/** The handler of a key selection or write stage; undefined for any other stage. */
export function SelectionStageHandlerOf(
  name: string,
): SelectionStageHandler | undefined {
  return SELECTION_STAGES.get(name);
}
