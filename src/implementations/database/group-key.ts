import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import type { IndexDefinition } from "@antelopejs/interface-database/schema";

import { indexedFields, isCompound } from "./indexes";
import { Func, IsListTerm, IsOfType, ReadPath } from "./utils";

/** The types of the values that hold others, geometry included. */
const NESTED_TYPE_NAMES = ["ARRAY", "OBJECT", "PTYPE<GEOMETRY>"];
/** Finds geometry in the JSON text of a value. */
const GEOMETRY_JSON = '"\\$reql_type\\$":"GEOMETRY"';

/**
 * `value` as a group key the server can order. Its order over objects, binary and geometry is
 * circular, at any depth of a value, and a group by such keys can end the server. A list keeps the
 * values apart: `[json, value]` for one that holds geometry, ordered by its JSON text first, and
 * `[value]` for any other list or object. The rest is the bare value, whose order is sound.
 */
function orderedKey(value: TermJson): TermJson {
  const isNested = IsOfType(value, NESTED_TYPE_NAMES);
  const nestedKey = Func((json) => [
    TermType.BRANCH,
    [
      [TermType.EQ, [[TermType.MATCH, [json, GEOMETRY_JSON]], null]],
      [TermType.MAKE_ARRAY, [value]],
      [TermType.MAKE_ARRAY, [json, value]],
    ],
  ]);
  const json: TermJson = [TermType.TO_JSON_STRING, [value]];
  return [
    TermType.BRANCH,
    [isNested, [TermType.FUNCALL, [nestedKey, json]], value],
  ];
}

/**
 * What `group` groups a row by: the field the index `name` reads, or `name` itself when it is no
 * index; for an index of several fields, an object of them. A field the row lacks counts as null.
 * Each value is an {@link orderedKey}, which {@link readGroupKey} reads back.
 */
export function buildGroupKey(
  name: string,
  definition: IndexDefinition,
): TermJson {
  const fields = indexedFields(name, definition);
  if (!isCompound(definition)) {
    return Func((row) => orderedKey(ReadPath(row, fields[0])));
  }
  return Func((row) =>
    Object.fromEntries(
      fields.map((field): [string, TermJson] => [
        field,
        orderedKey([TermType.DEFAULT, [ReadPath(row, field), null]]),
      ]),
    ),
  );
}

/** The group key a mapper sees, read back from the `group` that {@link buildGroupKey} made. */
export function readGroupKey(
  name: string,
  definition: IndexDefinition,
  group: TermJson,
): TermJson {
  const valueOf = (key: TermJson): TermJson => [
    TermType.BRANCH,
    [IsListTerm(key), [TermType.NTH, [key, -1]], key],
  ];
  if (!isCompound(definition)) {
    return valueOf(group);
  }
  return Object.fromEntries(
    indexedFields(name, definition).map((field): [string, TermJson] => [
      field,
      valueOf([TermType.BRACKET, [group, field]]),
    ]),
  );
}
