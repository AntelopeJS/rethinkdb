import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";

import { PrimaryKeyOf } from "./schema";
import {
  IsList,
  IsObject,
  IsTermJson,
  IsText,
  PRIMARY_KEY_FIELD,
} from "./utils";

const ORDER_KEEPING_TERMS = new Set<unknown>([
  TermType.FILTER,
  TermType.MAP,
  TermType.PLUCK,
  TermType.WITHOUT,
  TermType.INNER_JOIN,
  TermType.OUTER_JOIN,
]);

function primaryKeyOf(table: TermJson): string {
  const args = IsList(table) ? table[1] : undefined;
  const name = IsList(args) ? args[1] : undefined;
  return IsText(name) ? PrimaryKeyOf(name) : PRIMARY_KEY_FIELD;
}

/**
 * `term` with each table, range or `getAll` it reads in the order of a key, and the sides of a union
 * one after the other. The server reads them in an order a write changes, and its sort is stable:
 * rows that share the sorted value keep one order from page to page only when the sort reads them in
 * one. Any other source is left as it is.
 *
 * The server orders a range by its index, but not a `getAll`: each key of an index becomes the range
 * that holds only that key, one after the other. Primary keys, and keys only the server knows, are
 * sorted by primary key instead. The server refuses to write to the rows of several ranges.
 */
export function InKeyOrder(term: TermJson): TermJson {
  if (!IsList(term)) {
    return term;
  }
  const [type, args, options] = term;
  if (!IsList(args) || !args.every(IsTermJson)) {
    return term;
  }
  if (ORDER_KEEPING_TERMS.has(type)) {
    return [type, args.map((arg) => InKeyOrder(arg))];
  }
  if (type === TermType.UNION) {
    const sides = args.map((side) => InKeyOrder(side));
    return [type, sides, { interleave: false }];
  }
  const [source, ...rest] = args;
  const index =
    IsObject(options) && "index" in options && IsText(options.index)
      ? options.index
      : undefined;
  if (type === TermType.TABLE) {
    return [TermType.ORDER_BY, [term], { index: primaryKeyOf(term) }];
  }
  if (type === TermType.BETWEEN) {
    const order = { index: index ?? primaryKeyOf(source) };
    return [TermType.ORDER_BY, [term], order];
  }
  if (type !== TermType.GET_ALL) {
    return term;
  }
  const isListTerm = rest.some(
    (key) => IsList(key) && key[0] === TermType.ARGS,
  );
  if (index === undefined || rest.length === 0 || isListTerm) {
    return [TermType.ORDER_BY, [term, primaryKeyOf(source)]];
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

/** `term` with the sides of its unions read in any order: the server refuses a change feed on an ordered union. */
export function Interleaved(term: TermJson): TermJson {
  if (!IsList(term)) {
    return term;
  }
  const [type, args, ...options] = term;
  if (type === TermType.FUNC || !IsList(args) || !args.every(IsTermJson)) {
    return term;
  }
  const sources = args.map(Interleaved);
  return type === TermType.UNION
    ? [type, sources]
    : [type, sources, ...options];
}
