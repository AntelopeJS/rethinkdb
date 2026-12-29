import type { RunOptions } from "rethinkdb-ts";
import * as parser from "rethinkdb-ts/lib/response/response-parser";

import { IsObject } from "./implementations/database/utils";

type ParserModule = typeof parser;

/** A value the server sent, as JSON holds it. */
type Sent = string | number | boolean | null | Sent[] | SentObject;

interface SentObject {
  [field: string]: Sent;
}

const GROUPS = "GROUPED_DATA";

const parseNative: (value: Sent, options?: RunOptions) => Sent =
  parser.getNativeTypes;

function IsSentList(value: Sent): value is Sent[] {
  return Array.isArray(value);
}

/**
 * `value` as rethinkdb-ts reads it, with every field an own property: the driver assigns each
 * field, so a stored `__proto__` field would become the prototype of the row.
 */
function OwnFields(value: Sent, options?: RunOptions): Sent {
  if (IsSentList(value)) {
    return value.map((item) => OwnFields(item, options));
  }
  if (!IsObject(value)) {
    return value;
  }
  const { $reql_type$: type, data } = value;
  if (type && type !== GROUPS) {
    return parseNative(value, options);
  }
  if (type && options?.groupFormat !== "raw" && IsSentList(data)) {
    return data.filter(IsSentList).map(([group, reduction]) => ({
      group: OwnFields(group, options),
      reduction: OwnFields(reduction, options),
    }));
  }
  return Object.fromEntries(
    Object.entries(value).map(([field, held]) => [
      field,
      OwnFields(held, options),
    ]),
  );
}

function ReplaceParser(driver: ParserModule) {
  driver.getNativeTypes = OwnFields;
}

/** Makes every cursor of rethinkdb-ts read its rows with {@link OwnFields}. */
export function KeepRowFieldsOwn() {
  ReplaceParser(parser);
}
