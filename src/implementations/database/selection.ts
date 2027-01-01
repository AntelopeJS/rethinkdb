import assert from "node:assert";
import { TermType } from "rethinkdb-ts/lib/proto/enums";
import type { TermJson } from "rethinkdb-ts/lib/internal-types";
import { CROSS_INSTANCE } from "@antelopejs/interface-database/schema";
import type { WriteDocument } from "@antelopejs/interface-database/common";

import { applyStreamStages, FilterPredicate, type StreamTable } from "./stream";
import { executeBounded, executeTermJson } from "../../connection";
import { IsWriteResult } from "../../write-result";
import { SELECTION_STAGES } from "./selection-stages";
import { ExternalDatabaseName, GetOptions, IsExternal } from "../../config";
import { ExternalReads } from "./external-selection";
import { RunExternalWrite } from "./external-writes";
import {
  ConflictWithin,
  HasComputedKeys,
  InsertComputed,
  InsertGiven,
  ReadsTable,
  UpdateRows,
  WhileSelected,
} from "./instance-writes";
import { ReplaceRows } from "./replace";
import {
  assertInstanceIdText,
  ExecuteWrite,
  FindIndex,
  HasCrossInstanceIndex,
  IsValidInstance,
  UnknownInstanceError,
} from "./schema";
import {
  buildIndexedRead,
  buildIndexPredicate,
  buildInstanceScope,
  buildLookupKeys,
  hasUnreadableKey,
  isCompound,
  type IndexedRead,
  readKeys,
} from "./indexes";
import {
  DecodingContext,
  Func,
  IsList,
  IsListTerm,
  IsObject,
  IsTermJson,
  PRIMARY_KEY_FIELD,
  type QueryStage,
  StageNamed,
  TENANT_ID_FIELD,
} from "./utils";

type WriteResultType = "insert" | "update" | "replace" | "delete";

type ResultType = "stream" | "table" | "selection" | WriteResultType;

type InstanceId = string | typeof CROSS_INSTANCE | undefined;

type TenantContext = { kind: "scoped"; tenantId: string } | { kind: "cross" };

const WRITE_STAGES = new Set(["insert", "update", "replace", "delete"]);

/** Whether a query of this result ends in a write, which only `run` performs: its term is what it writes to. */
export function isWriteResult(
  resultType: ResultType,
): resultType is WriteResultType {
  return WRITE_STAGES.has(resultType);
}

function resolveTenantContext(
  schemaId: string,
  instanceId: InstanceId,
): TenantContext {
  if (instanceId === CROSS_INSTANCE) {
    return { kind: "cross" };
  }
  assertInstanceIdText(instanceId);
  const tenantId = instanceId ?? "";
  if (!IsValidInstance(schemaId, tenantId)) {
    throw new UnknownInstanceError(schemaId, tenantId);
  }
  return { kind: "scoped", tenantId };
}

export class SelectionQuery {
  public resultType: ResultType = "table";
  public isChangeStream = false;
  public singleElement = false;
  public newValue: TermJson = null;
  public conflictMode?: "update" | "replace";
  private insertRawArgs: WriteDocument[] = [];
  public term: TermJson;
  public readonly database: string;
  private readonly tenant: TenantContext;
  private scopedGet = false;
  /** The reads of an external instance's table; undefined on an owned instance. */
  public readonly external?: ExternalReads;
  private streamStages: QueryStage[] = [];
  private rawTarget?: TermJson;
  /** The predicates of the indexes this selection reads its rows by. */
  private readonly indexRechecks: TermJson[] = [];

  public constructor(
    public readonly schemaId: string,
    public readonly instanceId: InstanceId,
    public readonly tableName: string,
    public readonly context: DecodingContext,
  ) {
    if (IsExternal()) {
      this.external = new ExternalReads(schemaId, tableName, instanceId);
      this.database = ExternalDatabaseName();
    } else {
      this.database = schemaId;
    }
    this.tenant = this.external
      ? { kind: "cross" }
      : resolveTenantContext(schemaId, instanceId);
    const baseTerm: TermJson = [
      TermType.TABLE,
      [[TermType.DB, [this.database]], tableName],
    ];
    this.term =
      this.tenant.kind === "scoped"
        ? buildInstanceScope(baseTerm, this.tenant.tenantId)
        : baseTerm;
  }

  /** A context that binds no argument and decodes each nested query as a `SelectionQuery`. */
  public static newContext(): DecodingContext {
    return new DecodingContext((stages, context) =>
      SelectionQuery.decode(stages, context),
    );
  }

  public static decode(
    stages: QueryStage[],
    context: DecodingContext,
  ): SelectionQuery {
    const schemaId = StageNamed(stages[0], "schema").options.id;
    const instanceId = StageNamed(stages[1], "instance").options?.id;
    const tableName = StageNamed(stages[2], "table").options.id;

    const query = new SelectionQuery(schemaId, instanceId, tableName, context);
    query.addStages(stages.slice(3));
    return query;
  }

  private addStages(stages: QueryStage[]) {
    let writeStage: QueryStage | undefined;
    const lastStage = stages[stages.length - 1];
    if (lastStage && WRITE_STAGES.has(lastStage.stage)) {
      writeStage = lastStage;
      stages = stages.slice(0, -1);
    }

    const preStreamStages: QueryStage[] = [];
    let streamStages: QueryStage[] = [];

    for (const stage of stages) {
      if (SELECTION_STAGES.has(stage.stage) && streamStages.length === 0) {
        preStreamStages.push(stage);
      } else {
        streamStages.push(stage);
      }
    }

    this.isChangeStream = streamStages.some(({ stage }) => stage === "changes");
    preStreamStages.forEach((stage) =>
      SELECTION_STAGES.get(stage.stage)?.(this, stage),
    );

    if (this.scopedGet && !writeStage && streamStages[0]?.stage !== "changes") {
      this.term = [TermType.DEFAULT, [[TermType.NTH, [this.term, 0]], null]];
    }

    this.external?.refuseFeed(streamStages);
    this.rawTarget = this.term;
    this.streamStages = streamStages;
    if (this.external && (!writeStage || streamStages.length > 0)) {
      const ordered = this.external.indexedOrder(this.term, streamStages);
      this.streamStages = ordered ? streamStages.slice(1) : streamStages;
      ({ term: this.term, stages: streamStages } = this.external.rows(
        ordered ?? [this.term],
        this.singleElement,
        this.streamStages,
        this.context,
        !ordered && !writeStage,
      ));
    }

    if (streamStages.length > 0) {
      const result = applyStreamStages(
        this.term,
        streamStages,
        this.context,
        this.streamTable(writeStage !== undefined),
        this.singleElement,
      );
      this.term = result.term;
      this.isChangeStream = result.isChangeStream;
      this.singleElement = result.singleElement;
    }

    if (writeStage) {
      SELECTION_STAGES.get(writeStage.stage)?.(this, writeStage);
    }
  }

  private streamTable(isWritten: boolean): StreamTable {
    return {
      schemaId: this.schemaId,
      tableName: this.tableName,
      isWritten,
    };
  }

  public buildTerm(): TermJson {
    return this.term;
  }

  public async run(): Promise<any> {
    const RUN_HANDLERS = {
      insert: () => this.runInsert(),
      update: () =>
        UpdateRows(this.writeTarget(), this.newValue, this.rechecks()),
      replace: () => this.runReplace(),
      delete: () => this.runDelete(),
    } satisfies Record<WriteResultType, () => Promise<any>>;

    const resultType = this.resultType;
    if (isWriteResult(resultType)) {
      if (this.external) {
        return RunExternalWrite(this.database, this.external.table, {
          kind: resultType,
          value: this.insertRawArgs,
          target: await this.external.writeTarget(
            this.streamStages.length > 0 ? this.term : undefined,
            this.rawTarget ?? this.term,
          ),
          conflict: this.conflictMode,
        });
      }
      return RUN_HANDLERS[resultType]();
    }

    const timeoutMs = this.external
      ? GetOptions().statementTimeoutMs
      : undefined;
    const result: unknown =
      timeoutMs === undefined
        ? await executeTermJson(this.term)
        : await executeBounded(this.term, timeoutMs);
    if (result === null && this.singleElement) {
      return undefined;
    }
    return result;
  }

  /** The rows this query selected, in its instance or, with `CROSS_INSTANCE`, across all of them. */
  private writeTarget() {
    return { rows: this.term, schemaId: this.schemaId, ...this.tenant };
  }

  private async runInsert() {
    if (this.tenant.kind === "cross") {
      throw new Error(
        `Insert with CROSS_INSTANCE is not supported on table '${this.tableName}'`,
      );
    }
    const { tenantId } = this.tenant;
    const value = this.stampTenantId(this.newValue, tenantId);
    const insertOpts = this.conflictMode
      ? { conflict: ConflictWithin(tenantId, this.conflictMode) }
      : {};
    const run = HasComputedKeys(this.insertRawArgs)
      ? InsertComputed
      : InsertGiven;
    const target = { ...this.writeTarget(), rows: this.getTableTerm() };
    return run(target, value, insertOpts, this.insertRawArgs);
  }

  private stampTenantId(value: TermJson, tenantId: string): TermJson {
    if (Array.isArray(value) && value[0] === TermType.MAKE_ARRAY) {
      const documents: unknown = value[1];
      return [
        TermType.MAKE_ARRAY,
        IsList(documents)
          ? documents.map((doc) =>
              IsTermJson(doc) ? this.stampTenantId(doc, tenantId) : doc,
            )
          : documents,
      ];
    }
    if (Array.isArray(value)) {
      return [TermType.MERGE, [value, { [TENANT_ID_FIELD]: tenantId }]];
    }
    return IsObject(value) ? { ...value, [TENANT_ID_FIELD]: tenantId } : value;
  }

  public getTableTerm(): TermJson {
    return [TermType.TABLE, [[TermType.DB, [this.database]], this.tableName]];
  }

  public setGet(key: TermJson) {
    this.resultType = "selection";
    this.singleElement = true;
    this.scopedGet = this.isScopedTenant();
    this.term = this.scopedGet
      ? this.buildTenantFilterTerm([
          TermType.GET_ALL,
          [this.getTableTerm(), key],
        ])
      : [TermType.GET, [this.term, key]];
  }

  public buildTenantFilterTerm(baseTerm: TermJson): TermJson {
    assert(this.tenant.kind === "scoped");
    const tenantId = this.tenant.tenantId;
    const filterFn = Func((row) => [
      TermType.EQ,
      [[TermType.BRACKET, [row, TENANT_ID_FIELD]], tenantId],
    ]);
    return [TermType.FILTER, [baseTerm, filterFn]];
  }

  public selectByIndex(
    indexName: string | undefined,
    read: IndexedRead,
  ): TermJson {
    const definition =
      indexName === undefined
        ? undefined
        : FindIndex(this.schemaId, this.tableName, indexName);
    if (indexName === undefined || definition === undefined) {
      return this.selectWithoutDeclaredIndex(indexName, read);
    }
    return buildIndexedRead(
      {
        schemaId: this.schemaId,
        tableName: this.tableName,
        indexName,
        definition,
        table: this.getTableTerm(),
        source: this.term,
        tenantId:
          this.tenant.kind === "scoped" ? this.tenant.tenantId : undefined,
      },
      read,
    );
  }

  /** The rows whose value of `indexName`, an index or a field, `read` matches, without that index. */
  public selectByScan(indexName: string, read: IndexedRead): TermJson {
    const { schemaId, tableName } = this;
    const definition = FindIndex(schemaId, tableName, indexName) ?? {};
    const declared = { schemaId, tableName, indexName, definition };
    const predicate = buildIndexPredicate(declared, read.matches);
    this.recheckOnWrite(predicate);
    return [TermType.FILTER, [this.term, predicate]];
  }

  private selectWithoutDeclaredIndex(
    index: string | undefined,
    read: IndexedRead,
  ): TermJson {
    const lookup = { index, key: (value: TermJson) => value };
    if (!this.isScopedTenant()) {
      return read.lookup(this.term, lookup);
    }
    return this.buildTenantFilterTerm(read.lookup(this.getTableTerm(), lookup));
  }

  /** Has a write check `predicate`, a function of the row, again on each row it writes. */
  public recheckOnWrite(predicate: TermJson) {
    this.indexRechecks.push(predicate);
  }

  /**
   * The predicates this selection reads its rows by, index and filters, which a write checks
   * again on each row it writes. The server refuses a read of a table inside the function of a
   * write, so a predicate that reads one is only checked when the rows are read.
   */
  private rechecks(): TermJson[] {
    const filters = this.streamStages
      .filter(({ stage }) => stage === "filter")
      .map((stage) => FilterPredicate(stage, this.context));
    return [...this.indexRechecks, ...filters].filter(
      (predicate) => !ReadsTable(predicate),
    );
  }

  public isScopedTenant(): boolean {
    return this.tenant.kind === "scoped";
  }

  /**
   * The rows a lookup into this external table matches, by primary key or a native index, with
   * this query's own stream stages applied after them; undefined when no index serves it.
   */
  public externalLookup(
    otherKey: string,
    local: TermJson,
  ): TermJson | undefined {
    const source = this.external?.lookup(this.schemaId, otherKey, local);
    if (!source || this.resultType !== "table") {
      return undefined;
    }
    const table = this.streamTable(false);
    return applyStreamStages(source, this.streamStages, this.context, table)
      .term;
  }

  /**
   * The rows of this whole table or instance a lookup matches for the key or list of keys `local`,
   * in the order of a scan, by the primary key or by the entries of the index `otherKey`; undefined
   * when a stage follows the table or neither has that name. A list answers each row once; a single
   * key repeats a row whose `multi` index entries hold it twice, and a lookup takes the first row.
   */
  public indexedLookup(
    otherKey: string,
    local: TermJson,
  ): TermJson | undefined {
    const isWholeTable =
      !this.external &&
      this.resultType === "table" &&
      this.streamStages.length === 0;
    if (!isWholeTable) {
      return undefined;
    }
    const { schemaId, tableName } = this;
    const declared = FindIndex(schemaId, tableName, otherKey);
    const isIndexed = this.isScopedTenant()
      ? declared !== undefined || otherKey === PRIMARY_KEY_FIELD
      : HasCrossInstanceIndex(schemaId, tableName, otherKey);
    if (!isIndexed) {
      return (
        declared &&
        this.selectByIndex(otherKey, readKeys(buildLookupKeys(declared, local)))
      );
    }
    const definition = declared ?? {};
    const keys = buildLookupKeys(definition, local);
    const predicate = buildIndexPredicate(
      { schemaId, tableName, indexName: otherKey, definition },
      readKeys(keys).matches,
    );
    const scan: TermJson = [TermType.FILTER, [this.term, predicate]];
    if (otherKey === PRIMARY_KEY_FIELD) {
      const distinctKeys: TermJson = [TermType.DISTINCT, [keys]];
      const rows = this.selectByIndex(undefined, readKeys(distinctKeys));
      return [TermType.BRANCH, [hasUnreadableKey(keys, true), scan, rows]];
    }
    const rows = this.selectByIndex(otherKey, readKeys(keys));
    const isOneEntryPerRow = isCompound(definition) && !definition.multi;
    return [
      TermType.BRANCH,
      [
        hasUnreadableKey(keys, false),
        scan,
        isOneEntryPerRow ? false : IsListTerm(local),
        this.selectInScanOrder(rows, predicate),
        rows,
      ],
    ];
  }

  /**
   * The rows of `selection` read again by primary key: a read of several index keys groups its rows
   * by key and repeats a row several entries match, a filter does neither. `predicate` drops a row
   * updated between the two reads.
   */
  public selectInScanOrder(selection: TermJson, predicate: TermJson): TermJson {
    const ids: TermJson = [
      TermType.DISTINCT,
      [[TermType.BRACKET, [selection, PRIMARY_KEY_FIELD]]],
    ];
    const rows = this.selectByIndex(undefined, readKeys(ids));
    return [TermType.FILTER, [rows, predicate]];
  }

  private async runReplace() {
    if (this.tenant.kind === "cross") {
      throw new Error(
        `Replace with CROSS_INSTANCE is not supported on table '${this.tableName}' (would silently strip the tenant_id from the replaced document; use update for cross-instance mutations)`,
      );
    }
    return ReplaceRows(
      { ...this.writeTarget(), tenantId: this.tenant.tenantId },
      this.newValue,
      this.rechecks(),
    );
  }

  private async runDelete() {
    const rechecks = this.rechecks();
    const deleteTerm: TermJson =
      rechecks.length === 0
        ? [TermType.DELETE, [this.term]]
        : [
            TermType.REPLACE,
            [this.term, Func((row) => WhileSelected(row, rechecks, null))],
          ];
    const result: unknown = await ExecuteWrite(this.writeTarget(), deleteTerm);
    return IsWriteResult(result) ? result.deleted : 0;
  }

  public setInsertRawArgs(documents: WriteDocument | WriteDocument[]) {
    this.insertRawArgs = [documents].flat();
  }
}
