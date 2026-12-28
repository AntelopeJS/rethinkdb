import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import { IsQueryStage } from "@antelopejs/interface-database/common";
import { CROSS_INSTANCE } from "@antelopejs/interface-database/schema";

import { executeBounded, executeTermJson } from "../../connection";
import { ExternalDatabaseName, GetOptions } from "../../config";
import type { ExternalTable, KeyClass } from "./external-descriptor";
import { SortedPage } from "./external-page";
import {
  Func,
  KeyExpression,
  KeyValue,
  Normalized,
  SafeRowPredicate,
  StoredRowPredicate,
} from "./external-read";
import { HoldsNull } from "./indexes";
import { IsOnlyCounted } from "./instance-sort";
import { InKeyOrder } from "./key-order";
import { FindIndex, GetExternalTable } from "./schema";
import {
  DistinctKeys,
  type DecodingContext,
  GetAllKeys,
  IsText,
  IsTextList,
  LookupKeys,
  PRIMARY_KEY_BYTES,
  type QueryStage,
  ReadPath,
  StageNamed,
} from "./utils";

const ID_FIELD = "_id";
/** The stages that read the filtered rows of an index order no further than their answer needs. */
const PAGE_STAGES = new Set(["slice", "nth", "count"]);
const UNSCOPED_INSTANCES: readonly (string | symbol | undefined)[] = [
  undefined,
  "",
  CROSS_INSTANCE,
];

/** Refuses an instance lifecycle stage, since an external table has no instances to manage. */
export function ExternalInstanceRefusal(stage: string): Error {
  return new Error(
    `The '${stage}' stage manages instances, and an external instance's tables have none: read them through the default instance`,
  );
}

/** Refuses `atomicMutation`, whose contract writes revision fields the client's rows do not have. */
export function ExternalAtomicRefusal(table: string | undefined): Error {
  return new Error(
    `The 'atomicMutation' stage is not supported on table ${table}, an external table: its contract writes revision fields the client's rows do not have`,
  );
}

/** A decoded key: constant text parsed as the key's type, a runtime value converted on the server. */
function KeyTerm(key: KeyClass, decoded: TermJson): TermJson {
  return IsText(decoded) ? KeyValue(key, decoded) : KeyExpression(key, decoded);
}

/** Whether `key` is text the server takes as a primary key: no NUL, and not too long. */
function IsPrimaryText(key: TermJson): TermJson {
  return [
    TermType.AND,
    [
      [TermType.NE, [[TermType.MATCH, [key, "^[^\\x00]*$"]], null]],
      [
        TermType.LE,
        [
          [TermType.COUNT, [[TermType.COERCE_TO, [key, "BINARY"]]]],
          PRIMARY_KEY_BYTES,
        ],
      ],
    ],
  ];
}

function IsOfType(value: TermJson, types: string[]): TermJson {
  return [
    TermType.CONTAINS,
    [
      [TermType.MAKE_ARRAY, types],
      [TermType.TYPE_OF, [value]],
    ],
  ];
}

/** The keys of a text or number primary key among `keys`, each once: the server refuses to read the others. */
function PrimaryKeys(keys: TermJson): TermJson {
  const isReadable = Func((key) => [
    TermType.BRANCH,
    [IsOfType(key, ["STRING"]), IsPrimaryText(key), IsOfType(key, ["NUMBER"])],
  ]);
  return [TermType.DISTINCT, [[TermType.FILTER, [keys, isReadable]]]];
}

/** The keys of a secondary index among `keys`, each once: the server refuses null, a document, and a list of either. */
function SecondaryKeys(keys: TermJson): TermJson {
  const isRefused = Func((value) => IsOfType(value, ["NULL", "OBJECT"]));
  const isReadable = Func((key) => [
    TermType.NOT,
    [[TermType.CONTAINS, [LookupKeys(key), isRefused]]],
  ]);
  return [TermType.DISTINCT, [[TermType.FILTER, [keys, isReadable]]]];
}

/** Whether `stages` are one `count` of whole rows, not of the distinct values of a field. */
function IsRowCount(stages: QueryStage[]): boolean {
  const [stage] = stages;
  return (
    stages.length === 1 && stage.stage === "count" && !stage.options?.field
  );
}

/**
 * The reads of one external table, for `SelectionQuery`: the table of the configured database
 * under its own name, keys converted to the primary key's type, declared indexes resolved to the
 * table's own, and the one normalizing map after the native selection.
 */
export class ExternalReads {
  public readonly table: ExternalTable;

  public constructor(
    private readonly schemaId: string,
    tableName: string,
    instanceId: string | typeof CROSS_INSTANCE | undefined,
  ) {
    if (!UNSCOPED_INSTANCES.includes(instanceId)) {
      throw new Error(
        `Table ${tableName} is an external table and has no instances, so instance '${String(instanceId)}' names nothing: read it through the default instance`,
      );
    }
    this.table = GetExternalTable(schemaId, tableName);
  }

  public tableTerm(): TermJson {
    return [
      TermType.TABLE,
      [[TermType.DB, [ExternalDatabaseName()]], this.table.table],
    ];
  }

  public requireKey(): KeyClass {
    if (!this.table.key) {
      throw new Error(
        `The rows of table ${this.table.table} have no _id and cannot be read by key, since ${this.table.keyless}: filter on a field, or getAll by a field name`,
      );
    }
    return this.table.key;
  }

  public refuseFeed(stages: QueryStage[]) {
    if (stages.some((stage) => stage.stage === "changes")) {
      throw new Error(
        `changes() is not supported on table ${this.table.table}, an external table: the adapter reads no feed of the client's database`,
      );
    }
  }

  /**
   * The rows an external write applies to: the native selection itself, or, when stream stages
   * selected them, the rows of the `_id`s those stages answer. A table without a usable key keeps its
   * selection, which the write refuses.
   */
  public async writeTarget(
    selected: TermJson | undefined,
    raw: TermJson,
  ): Promise<TermJson> {
    const { key } = this.table;
    if (selected === undefined || !key) {
      return raw;
    }
    const read: TermJson = [
      TermType.MAP,
      [selected, Func((row) => [TermType.BRACKET, [row, ID_FIELD]])],
    ];
    const timeoutMs = GetOptions().statementTimeoutMs;
    const ids: unknown =
      timeoutMs === undefined
        ? await executeTermJson(read)
        : await executeBounded(read, timeoutMs);
    return [
      TermType.GET_ALL,
      [
        this.tableTerm(),
        ...(IsTextList(ids) ? ids : []).map((id) => KeyValue(key, id)),
      ],
    ];
  }

  /** The refusal of an update computed from the row, which the write-back guard cannot check. */
  public mapperRefusal(): Error {
    return new Error(
      `An update of table ${this.table.table} computed from the row is not supported on an external table: pass the new field values`,
    );
  }

  public get(decoded: TermJson): TermJson {
    return [
      TermType.GET,
      [this.tableTerm(), KeyTerm(this.requireKey(), decoded)],
    ];
  }

  private isPrimary(index: string | undefined): boolean {
    return (
      index === undefined ||
      index === ID_FIELD ||
      index === this.table.primaryKey
    );
  }

  /**
   * The table's own index over the fields a declared index names, or the name itself, when it is
   * a multi index exactly when the declared one is.
   */
  private nativeIndex(schemaId: string, index: string): string | undefined {
    const declared = FindIndex(schemaId, this.table.table, index);
    const wanted = (declared?.fields ?? [index]).join(",");
    const multi = declared?.multi ?? false;
    const [name] = Object.entries(this.table.indexes).find(
      ([candidate, fields]) =>
        fields.join(",") === wanted &&
        this.table.multiIndexes.includes(candidate) === multi,
    ) ?? [undefined];
    return name;
  }

  /** A scan matching what the declared index would hold: each array entry of a multi index. */
  private filtered(
    schemaId: string,
    index: string,
    matches: (value: TermJson) => TermJson,
  ): TermJson {
    const declared = FindIndex(schemaId, this.table.table, index);
    const fields = declared?.fields ?? [index];
    const entry = declared?.multi
      ? (value: TermJson): TermJson => [
          TermType.CONTAINS,
          [
            [
              TermType.BRANCH,
              [
                [TermType.EQ, [[TermType.TYPE_OF, [value]], "ARRAY"]],
                value,
                [TermType.MAKE_ARRAY, [value]],
              ],
            ],
            Func(matches),
          ],
        ]
      : matches;
    const value = (row: TermJson): TermJson =>
      fields.length === 1
        ? [TermType.DEFAULT, [ReadPath(row, fields[0]), null]]
        : [
            TermType.MAKE_ARRAY,
            fields.map((field) => [
              TermType.DEFAULT,
              [ReadPath(row, field), null],
            ]),
          ];
    return [
      TermType.FILTER,
      [this.tableTerm(), Func((row) => entry(value(row)))],
    ];
  }

  /** The rows `read` answers from the index `native`, each once: a `multi` index holds a row once per element. */
  private once(native: string, read: TermJson): TermJson {
    if (!this.table.multiIndexes.includes(native)) {
      return read;
    }
    const ids: TermJson = [
      TermType.DISTINCT,
      [[TermType.BRACKET, [read, this.table.primaryKey]]],
    ];
    return GetAllKeys(this.tableTerm(), ids);
  }

  public getAll(
    schemaId: string,
    index: string | undefined,
    keys: TermJson[],
  ): TermJson {
    if (this.isPrimary(index)) {
      const key = this.requireKey();
      const stored = keys.map((value) => KeyTerm(key, value));
      return [TermType.GET_ALL, [this.tableTerm(), ...DistinctKeys(stored)]];
    }
    const native = this.nativeIndex(schemaId, String(index));
    if (native) {
      return this.once(native, [
        TermType.GET_ALL,
        [this.tableTerm(), ...DistinctKeys(keys)],
        { index: native },
      ]);
    }
    return this.filtered(schemaId, String(index), (value) => [
      TermType.CONTAINS,
      [[TermType.MAKE_ARRAY, keys], value],
    ]);
  }

  public between(
    schemaId: string,
    index: string | undefined,
    low: TermJson,
    high: TermJson,
  ): TermJson {
    if (this.isPrimary(index)) {
      const key = this.requireKey();
      return [
        TermType.BETWEEN,
        [this.tableTerm(), KeyTerm(key, low), KeyTerm(key, high)],
      ];
    }
    const native = this.nativeIndex(schemaId, String(index));
    if (native && ![low, high].some(HoldsNull)) {
      return this.once(native, [
        TermType.BETWEEN,
        [this.tableTerm(), low, high],
        { index: native },
      ]);
    }
    return this.filtered(schemaId, String(index), (value) => [
      TermType.AND,
      [
        [TermType.GE, [value, low]],
        [TermType.LT, [value, high]],
      ],
    ]);
  }

  /**
   * An `orderBy` that comes first, on the primary key or a native index, sorts the table by that
   * index before normalizing: the selections to read one after the other, the rows a secondary index
   * lacks last. Undefined when it cannot. A `multi` index cannot: it holds a row once per element.
   * A sort that is only counted answers `term` unsorted, with the rows an index would leave out.
   */
  public indexedOrder(
    term: TermJson,
    stages: QueryStage[],
  ): TermJson[] | undefined {
    const [stage] = stages;
    if (!IsQueryStage(stage, "orderBy")) {
      return undefined;
    }
    if (IsOnlyCounted(stages, stage)) {
      return [term];
    }
    if (!Array.isArray(term) || term[0] !== TermType.TABLE) {
      return undefined;
    }
    const index: string = stage.options.index;
    const native = this.isPrimary(index)
      ? this.table.primaryKey
      : this.nativeIndex(this.schemaId, index);
    if (!native || this.table.multiIndexes.includes(native)) {
      return undefined;
    }
    const indexValue =
      stage.options.direction === "desc" ? [TermType.DESC, [native]] : native;
    const ordered: TermJson = [
      TermType.ORDER_BY,
      [term],
      { index: indexValue },
    ];
    return this.isPrimary(index)
      ? [ordered]
      : [
          ordered,
          this.unindexed(InKeyOrder(term), this.table.indexes[native] ?? []),
        ];
  }

  /**
   * The rows a secondary index leaves out, those missing an indexed field or holding null there,
   * which an index order would otherwise drop: they follow the ordered rows.
   */
  private unindexed(term: TermJson, fields: string[]): TermJson {
    return [
      TermType.FILTER,
      [
        term,
        Func((row) => [
          TermType.OR,
          fields.map((field) => [
            TermType.EQ,
            [
              [TermType.DEFAULT, [[TermType.BRACKET, [row, field]], null]],
              null,
            ],
          ]),
        ]),
      ],
    ];
  }

  /**
   * The predicates of the filters that open `stages`, for each side of an index order to run in the
   * reads of its shards. There are none unless every one can move and only a page or a count
   * follows: a side filters rows past the page, so a predicate or a later stage that can fail on a
   * row would fail a page that ends before that row.
   */
  private sidePredicates(
    stages: QueryStage[],
    context: DecodingContext,
  ): TermJson[] {
    const end = stages.findIndex(({ stage }) => stage !== "filter");
    if (end !== -1 && !PAGE_STAGES.has(stages[end].stage)) {
      return [];
    }
    const filters = end === -1 ? stages : stages.slice(0, end);
    const predicates = filters.map((stage) =>
      SafeRowPredicate(
        this.table,
        StageNamed(stage, "filter").args[0],
        context,
      ),
    );
    return predicates.every((predicate) => predicate !== undefined)
      ? predicates
      : [];
  }

  /**
   * The rows `stages` read from native selections, one after the other, normalized, and the stages
   * left to apply to them. The first filters run on the stored rows while each one names the fields
   * it reads. When `sortsPage` and no filter did, a sort and a page that come first run on the
   * stored rows. When the stages left only count the rows, the stored rows are answered as they
   * are, since that answer depends on no field.
   */
  public rows(
    selections: TermJson[],
    singleElement: boolean,
    stages: QueryStage[],
    context: DecodingContext,
    sortsPage: boolean,
  ) {
    const moved =
      selections.length > 1 ? this.sidePredicates(stages, context) : [];
    const sides = selections.map((selection) =>
      moved.reduce<TermJson>(
        (rows, predicate) => [TermType.FILTER, [rows, predicate]],
        selection,
      ),
    );
    let term: TermJson =
      sides.length > 1
        ? [TermType.UNION, sides, { interleave: false }]
        : sides[0];
    let left = stages.slice(moved.length);
    while (!singleElement && left[0]?.stage === "filter") {
      const [func] = left[0].args;
      const predicate = StoredRowPredicate(this.table, func, context);
      if (!predicate) {
        break;
      }
      term = [TermType.FILTER, [term, predicate]];
      left = left.slice(1);
    }
    const page =
      sortsPage && !singleElement && left.length === stages.length
        ? SortedPage(this.table, this.schemaId, term, left)
        : undefined;
    if (page) {
      term = page;
      left = left.slice(2);
    }
    const isCounted = !singleElement && IsRowCount(left);
    return {
      term: isCounted ? term : Normalized(this.table, term, singleElement),
      stages: left,
    };
  }

  /**
   * A lookup into this table: by primary key or a native index on the stored rows, then normalized.
   * A list of keys answers each row once, and a key the server refuses to read matches none.
   */
  public lookup(
    schemaId: string,
    otherKey: string,
    local: TermJson,
  ): TermJson | undefined {
    const { key } = this.table;
    if (this.isPrimary(otherKey) && key) {
      const keys =
        key === "array"
          ? [TermType.MAKE_ARRAY, [KeyExpression(key, local)]]
          : PrimaryKeys([
              TermType.MAP,
              [LookupKeys(local), Func((value) => KeyExpression(key, value))],
            ]);
      const rows = GetAllKeys(this.tableTerm(), keys);
      return Normalized(this.table, rows, false);
    }
    const native = this.nativeIndex(schemaId, otherKey);
    if (!native) {
      return undefined;
    }
    const keys = SecondaryKeys(LookupKeys(local));
    const rows = GetAllKeys(this.tableTerm(), keys, { index: native });
    return Normalized(this.table, this.once(native, rows), false);
  }
}
