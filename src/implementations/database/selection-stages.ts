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
import { DistinctKeys, Func, type QueryStage, StageNamed } from "./utils";

type SelectionStageHandler = (query: SelectionQuery, stage: QueryStage) => void;

/** The most keys of a `getAll` a write checks each row against again: the check scans the keys for each row. */
const MAX_RECHECKED_KEYS = 64;

function updateChanges(query: SelectionQuery, changes: TermJson): TermJson {
  const cleared = ClearUndefined(changes);
  return query.isScopedTenant() ? WithoutInstance(cleared) : cleared;
}

/**
 * The rows `read` selects by `index`, each once, which a write checks again against the index when
 * `isRechecked`. A `multi` index holds a row once per element, so its rows are read again by
 * primary key, except for a change feed, which has to follow the index.
 */
function SelectOnce(
  query: SelectionQuery,
  index: string | undefined,
  read: IndexedRead,
  isRechecked: boolean,
): TermJson {
  const rows = query.selectByIndex(index, read);
  const { schemaId, tableName } = query;
  const definition = index && FindIndex(schemaId, tableName, index);
  if (!definition) {
    return rows;
  }
  const declared = { schemaId, tableName, indexName: index, definition };
  const predicate = buildIndexPredicate(declared, read.matches);
  if (isRechecked) {
    query.recheckOnWrite(predicate);
  }
  const repeatsRows =
    definition.multi &&
    (query.isScopedTenant() || definition.crossInstance) &&
    !query.isChangeStream;
  return repeatsRows ? query.selectInScanOrder(rows, predicate) : rows;
}

/** The handler of each key selection or write stage. */
export const SELECTION_STAGES = new Map<string, SelectionStageHandler>([
  [
    "get",
    (query, stage) => {
      const [rawKey] = StageNamed(stage, "get").args;
      const key = DecodeValue(rawKey, query.context);
      if (query.external) {
        query.resultType = "selection";
        query.singleElement = true;
        query.term = query.external.get(key);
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
      const keys = Array.isArray(rawKeys)
        ? rawKeys.map((k) => DecodeValue(k, query.context))
        : [DecodeValue(rawKeys, query.context)];
      const read: IndexedRead = {
        lookup: (source, target) => [
          TermType.GET_ALL,
          [source, ...DistinctKeys(keys.map(target.key))],
          indexOptions(target.index),
        ],
        matches: (value) => [
          TermType.CONTAINS,
          [[TermType.MAKE_ARRAY, keys], value],
        ],
      };
      query.term = query.external
        ? query.external.select(options?.index, read)
        : SelectOnce(
            query,
            options?.index,
            read,
            keys.length <= MAX_RECHECKED_KEYS,
          );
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
      const low = DecodeValue(rawLow, query.context);
      const high = DecodeValue(rawHigh, query.context);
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
      const hasNull = [low, high].some(HoldsNull);
      query.term = query.external
        ? query.external.select(options?.index, read, !hasNull)
        : hasNull
          ? query.selectByScan(options.index, read)
          : SelectOnce(query, options?.index, read, true);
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
      const context = query.context.unbound();
      const decode = (document: WriteDocument) => {
        const decoded = DecodeValue(document, context);
        return options?.conflict === "update"
          ? ClearUndefined(decoded)
          : decoded;
      };
      query.newValue = Array.isArray(documents)
        ? [TermType.MAKE_ARRAY, documents.map(decode)]
        : decode(documents);
      query.conflictMode = options?.conflict;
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
        query.newValue = Func((docVar) =>
          updateChanges(
            query,
            DecodeFunction(updater, query.context.unbound(), [docVar]) ?? null,
          ),
        );
        return;
      }
      const [document] = update.args;
      if (query.external) {
        query.setInsertRawArgs(document);
        return;
      }
      const changes = DecodeValue(document, query.context.unbound());
      query.newValue = updateChanges(query, changes);
    },
  ],
  [
    "replace",
    (query, stage) => {
      const [document] = StageNamed(stage, "replace").args;
      query.resultType = "replace";
      query.setInsertRawArgs(document);
      query.newValue = DecodeValue(document, query.context.unbound());
    },
  ],
  [
    "delete",
    (query) => {
      query.resultType = "delete";
    },
  ],
]);
