import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";

import { IsList, IsObject, IsTermJson, IsText } from "./utils";

const ORDER_KEEPING_TERMS = new Set<unknown>([
  TermType.FILTER,
  TermType.MAP,
  TermType.PLUCK,
  TermType.WITHOUT,
]);

/**
 * `term` with its table, range or `getAll` read in the order of a key. The server reads them in an
 * order a write changes, and its sort is stable: rows that share the sorted value keep one order
 * from page to page only when the sort reads them in one. Any other source is left as it is.
 *
 * The server orders a range by its index, but not a `getAll`: each key of an index becomes the range
 * that holds only that key, one after the other. Primary keys, and keys only the server knows, are
 * sorted by primary key instead. The server refuses to write to the rows of several ranges.
 */
export function InKeyOrder(term: TermJson, primaryKey: string): TermJson {
  if (!IsList(term)) {
    return term;
  }
  const [type, args, options] = term;
  if (!IsList(args) || !args.every(IsTermJson)) {
    return term;
  }
  const [source, ...rest] = args;
  if (ORDER_KEEPING_TERMS.has(type)) {
    return [type, [InKeyOrder(source, primaryKey), ...rest]];
  }
  const index =
    IsObject(options) && "index" in options && IsText(options.index)
      ? options.index
      : undefined;
  if (type === TermType.TABLE || type === TermType.BETWEEN) {
    return [TermType.ORDER_BY, [term], { index: index ?? primaryKey }];
  }
  if (type !== TermType.GET_ALL) {
    return term;
  }
  const isListTerm = rest.some(
    (key) => IsList(key) && key[0] === TermType.ARGS,
  );
  if (index === undefined || rest.length === 0 || isListTerm) {
    return [TermType.ORDER_BY, [term, primaryKey]];
  }
  const ranges = rest.map((key): TermJson => {
    const range: TermJson = [
      TermType.BETWEEN,
      [source, key, key],
      { index, right_bound: "closed" },
    ];
    return [TermType.ORDER_BY, [range], { index }];
  });
  return ranges.length === 1
    ? ranges[0]
    : [TermType.UNION, ranges, { interleave: false }];
}
