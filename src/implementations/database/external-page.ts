import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";

import type { ExternalTable } from "./external-descriptor";
import { NormalizedRow } from "./external-read";
import { InKeyOrder } from "./key-order";
import { FindIndex } from "./schema";
import { allocateArgNumber, Func, IsNumber, type QueryStage } from "./utils";

/** The largest `limit` the server takes: it refuses a read past it, so such a page is left as it is. */
const LARGEST_LIMIT = 2 ** 31 - 1;

function IsWhole(value: unknown): value is number {
  return IsNumber(value) && Number.isInteger(value) && value >= 0;
}

/** `date` as its epoch time, which sorts alike and which the server compares faster, or null. */
function EpochTime(date: TermJson): TermJson {
  const epochTime = Func((time) => [
    TermType.BRANCH,
    [[TermType.EQ, [time, null]], null, [TermType.TO_EPOCH_TIME, [time]]],
  ]);
  return [TermType.FUNCALL, [epochTime, date]];
}

/** The list `term` answers, from its last element to its first. */
function Reversed(term: TermJson): TermJson {
  const reverse = Func((list) => {
    const positions = [TermType.RANGE, [[TermType.COUNT, [list]]]];
    const fromEnd = Func((position) => [
      TermType.NTH,
      [list, [TermType.SUB, [-1, position]]],
    ]);
    return [
      TermType.MAP,
      [[TermType.COERCE_TO, [positions, "array"]], fromEnd],
    ];
  });
  return [TermType.FUNCALL, [reverse, term]];
}

/**
 * The list `entries` answers, sorted by `orderBy` on their first two elements unless each entry is
 * already below the next one.
 */
function InAscendingOrder(entries: TermJson): TermJson {
  const [leftId, rightId] = [allocateArgNumber(), allocateArgNumber()];
  const isBelowNext = [
    TermType.FUNC,
    [
      [TermType.MAKE_ARRAY, [leftId, rightId]],
      [
        TermType.LT,
        [
          [TermType.VAR, [leftId]],
          [TermType.VAR, [rightId]],
        ],
      ],
    ],
  ];
  const ordered = Func((list) => {
    const comparisons = [
      TermType.MAP,
      [list, [TermType.SKIP, [list, 1]], isBelowNext],
    ];
    const keys = [0, 1].map((place) =>
      Func((entry) => [TermType.NTH, [entry, place]]),
    );
    return [
      TermType.BRANCH,
      [
        [TermType.CONTAINS, [comparisons, false]],
        [TermType.ORDER_BY, [list, ...keys]],
        list,
      ],
    ];
  });
  return [TermType.FUNCALL, [ordered, entries]];
}

/**
 * The stored rows of the page that `stages` start with, an `orderBy` on one declared field and a
 * `slice` of constant bounds, so that only those rows are normalized; undefined for other stages.
 *
 * `distinct` does the sort: it answers a sorted list and compares natively, while `orderBy` calls a
 * function for each comparison. No row is dropped, since each entry holds the position of its row,
 * which also keeps tied rows in the order they are read. That position is negated for a descending
 * page, read from the end of the list. RethinkDB does not document the order of `distinct`, so the
 * same query checks the list and sorts it with `orderBy` when a server answers another order.
 */
export function SortedPage(
  table: ExternalTable,
  schemaId: string,
  term: TermJson,
  stages: QueryStage[],
): TermJson | undefined {
  const [sort, slice] = stages;
  if (sort?.stage !== "orderBy" || slice?.stage !== "slice") {
    return undefined;
  }
  const { index, direction } = sort.options;
  const fields = FindIndex(schemaId, table.table, index)?.fields ?? [index];
  const [offset, count] = slice.args;
  const [field] = fields;
  const [rowId, positionId] = [allocateArgNumber(), allocateArgNumber()];
  const row: TermJson = [TermType.VAR, [rowId]];
  const position: TermJson = [TermType.VAR, [positionId]];
  const values = NormalizedRow(table, row);
  const isPage =
    IsWhole(offset) &&
    IsWhole(count) &&
    offset + count <= LARGEST_LIMIT &&
    fields.length === 1 &&
    !field.includes(".") &&
    Object.hasOwn(values, field);
  if (!isPage) {
    return undefined;
  }
  const isDate = table.fields[field]?.kind === "date";
  const isDescending = direction === "desc";
  const entry = [
    TermType.MAKE_ARRAY,
    [
      isDate ? EpochTime(values[field]) : values[field],
      isDescending ? [TermType.SUB, [0, position]] : position,
      row,
    ],
  ];
  const toEntry = [
    TermType.FUNC,
    [[TermType.MAKE_ARRAY, [rowId, positionId]], entry],
  ];
  const entries = [TermType.MAP, [InKeyOrder(term), [TermType.RANGE], toEntry]];
  const sorted = InAscendingOrder([TermType.DISTINCT, [entries]]);
  const end = offset + count;
  const page: TermJson = isDescending
    ? Reversed([
        TermType.SLICE,
        [sorted, -end - 1, -offset - 1],
        { left_bound: "open", right_bound: "closed" },
      ])
    : [TermType.SLICE, [sorted, offset, end]];
  return [TermType.MAP, [page, Func((ranked) => [TermType.NTH, [ranked, 2]])]];
}
