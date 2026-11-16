/**
 * The one place MemOS touches the SQLite engine: Node's built-in `node:sqlite`
 * (`DatabaseSync`, Node 22.13+ and the Node inside Electron), so storage needs
 * no native add-on and no per-runtime binary.
 *
 * `SqliteConnection` keeps the behaviour the storage layer was written against:
 *   - statements bind one argument the same way everywhere: `undefined` means
 *     no parameters, an array is a positional list, a plain object binds named
 *     parameters (`@name`, `:name`, `$name` by bare key; unknown keys are
 *     ignored; `undefined` values bind NULL), anything else is one positional
 *     value;
 *   - rows come back as plain objects, BLOB columns as `Buffer` (zero-copy
 *     view), integers as numbers (beyond 2^53 they read through BigInt and
 *     lose precision exactly as before instead of throwing);
 *   - `run()` reports `changes` as a number and `lastInsertRowid` as given;
 *   - errors carry a SQLite result-code name in `code` (`SQLITE_BUSY`,
 *     `SQLITE_CONSTRAINT_UNIQUE`, ...) plus the engine's `errcode`/`errstr`;
 *   - `transaction()` runs `BEGIN [DEFERRED|IMMEDIATE|EXCLUSIVE]` ... `COMMIT`,
 *     a SAVEPOINT when a transaction is already open, and rolls back on throw;
 *     a body that returns a promise is rolled back and refused with a TypeError;
 *   - prepared statements are cached per SQL text and reused.
 *
 * `SQLITE_DBCONFIG_DEFENSIVE` is switched on explicitly at open where the
 * runtime exposes it (`enableDefensive`, present in Electron 44's Node 24);
 * older Node 22 releases have no switch and keep SQLite's own default.
 */

import { createRequire } from "node:module";

// ─── Engine surface (the subset of node:sqlite MemOS uses) ───────────────────

/** Values SQLite can bind. */
export type SqliteValue = null | number | bigint | string | Uint8Array;

/** Result of a write statement. */
export interface RunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

interface NativeRunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

interface NativeStatement {
  run(...params: unknown[]): NativeRunResult;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  iterate(...params: unknown[]): IterableIterator<unknown>;
  setAllowUnknownNamedParameters?(enabled: boolean): void;
  setReadBigInts?(enabled: boolean): void;
}

/** The raw `node:sqlite` `DatabaseSync` handle, typed to what MemOS uses. */
export interface SqliteDatabase {
  readonly isOpen?: boolean;
  readonly isTransaction?: boolean;
  exec(sql: string): void;
  prepare(sql: string): NativeStatement;
  close(): void;
  enableDefensive?(active: boolean): void;
}

interface DatabaseSyncOptions {
  readOnly?: boolean;
  enableForeignKeyConstraints?: boolean;
  enableDoubleQuotedStringLiterals?: boolean;
}

interface SqliteModule {
  DatabaseSync: new (location: string, options?: DatabaseSyncOptions) => SqliteDatabase;
}

/** Prepared statement facade; one bind argument, see the module comment. */
export interface SqliteStatement<TArgs = unknown, TRow = unknown> {
  run(args?: TArgs): RunResult;
  get(args?: TArgs): TRow | undefined;
  all(args?: TArgs): TRow[];
  /** Iterate lazily; useful for large result sets. */
  iterate(args?: TArgs): IterableIterator<TRow>;
}

export type TransactionMode = "deferred" | "immediate" | "exclusive";

// ─── Loading ─────────────────────────────────────────────────────────────────

const nodeRequire = createRequire(import.meta.url);
let sqliteModule: SqliteModule | undefined;

/**
 * Load `node:sqlite` once. Node 22 announces the module with a one-time
 * "SQLite is an experimental feature" ExperimentalWarning on first load; that
 * single warning is dropped here (every other warning passes through) because
 * the storage layer pins the API it uses and the notice would otherwise print
 * into the host's stderr on every start. Newer runtimes do not emit it.
 */
function loadSqlite(): SqliteModule {
  if (sqliteModule) return sqliteModule;
  const emitWarning = process.emitWarning;
  const filtered = function (this: unknown, warning: string | Error, ...rest: unknown[]): void {
    const message = typeof warning === "string" ? warning : warning?.message;
    const option = rest[0];
    const type = typeof option === "string"
      ? option
      : (option as { type?: unknown } | undefined)?.type ?? (warning instanceof Error ? warning.name : undefined);
    if (type === "ExperimentalWarning" && typeof message === "string"
      && message.startsWith("SQLite is an experimental feature")) return;
    (emitWarning as (...args: unknown[]) => void).call(process, warning, ...rest);
  };
  process.emitWarning = filtered as typeof process.emitWarning;
  try {
    sqliteModule = nodeRequire("node:sqlite") as SqliteModule;
  } finally {
    process.emitWarning = emitWarning;
  }
  return sqliteModule;
}

// ─── Errors ──────────────────────────────────────────────────────────────────

const PRIMARY_CODES: Record<number, string> = {
  1: "ERROR", 2: "INTERNAL", 3: "PERM", 4: "ABORT", 5: "BUSY", 6: "LOCKED", 7: "NOMEM",
  8: "READONLY", 9: "INTERRUPT", 10: "IOERR", 11: "CORRUPT", 12: "NOTFOUND", 13: "FULL",
  14: "CANTOPEN", 15: "PROTOCOL", 16: "EMPTY", 17: "SCHEMA", 18: "TOOBIG", 19: "CONSTRAINT",
  20: "MISMATCH", 21: "MISUSE", 22: "NOLFS", 23: "AUTH", 24: "FORMAT", 25: "RANGE",
  26: "NOTADB", 27: "NOTICE", 28: "WARNING", 100: "ROW", 101: "DONE",
};

/** Extended result-code suffixes by primary code, indexed by `errcode >> 8`. */
const EXTENDED_CODES: Record<number, readonly string[]> = {
  1: ["", "MISSING_COLLSEQ", "RETRY", "SNAPSHOT", "RESERVESIZE", "KEY", "UNABLE"],
  4: ["", "", "ROLLBACK"],
  5: ["", "RECOVERY", "SNAPSHOT", "TIMEOUT"],
  6: ["", "SHAREDCACHE", "VTAB"],
  8: ["", "RECOVERY", "CANTLOCK", "ROLLBACK", "DBMOVED", "CANTINIT", "DIRECTORY"],
  10: ["", "READ", "SHORT_READ", "WRITE", "FSYNC", "DIR_FSYNC", "TRUNCATE", "FSTAT", "UNLOCK",
    "RDLOCK", "DELETE", "BLOCKED", "NOMEM", "ACCESS", "CHECKRESERVEDLOCK", "LOCK", "CLOSE",
    "DIR_CLOSE", "SHMOPEN", "SHMSIZE", "SHMLOCK", "SHMMAP", "SEEK", "DELETE_NOENT", "MMAP",
    "GETTEMPPATH", "CONVPATH", "VNODE", "AUTH", "BEGIN_ATOMIC", "COMMIT_ATOMIC",
    "ROLLBACK_ATOMIC", "DATA", "CORRUPTFS", "IN_PAGE", "BADKEY", "CODEC"],
  11: ["", "VTAB", "SEQUENCE", "INDEX"],
  14: ["", "NOTEMPDIR", "ISDIR", "FULLPATH", "CONVPATH", "DIRTYWAL", "SYMLINK"],
  19: ["", "CHECK", "COMMITHOOK", "FOREIGNKEY", "FUNCTION", "NOTNULL", "PRIMARYKEY", "TRIGGER",
    "UNIQUE", "VTAB", "ROWID", "PINNED", "DATATYPE"],
  23: ["", "USER"],
  27: ["", "RECOVER_WAL", "RECOVER_ROLLBACK", "RBU"],
  28: ["", "AUTOINDEX"],
};

/** `SQLITE_<NAME>` for an (extended) SQLite result code. */
export function sqliteCodeName(errcode: number): string {
  const primary = errcode & 0xff;
  const base = PRIMARY_CODES[primary];
  if (base === undefined) return `SQLITE_UNKNOWN_${errcode}`;
  const suffix = EXTENDED_CODES[primary]?.[errcode >> 8];
  return suffix ? `SQLITE_${base}_${suffix}` : `SQLITE_${base}`;
}

/** An error raised by the engine, with its SQLite result-code name in `code`. */
export interface SqliteError extends Error {
  code: string;
  errcode?: number;
  errstr?: string;
}

/** Give engine errors their SQLite code name; other errors pass through unchanged. */
function normalizeError(err: unknown): unknown {
  if (err instanceof Error) {
    const e = err as Partial<SqliteError>;
    if (e.code === "ERR_SQLITE_ERROR" && typeof e.errcode === "number") e.code = sqliteCodeName(e.errcode);
  }
  return err;
}

/**
 * A transaction body must finish synchronously: work after an `await` would run
 * outside the transaction. As with the previous engine binding, a body that returns a promise
 * (or any thenable) is refused; the caller rolls back before throwing this.
 */
function asyncTransactionError(): TypeError {
  return new TypeError("Transaction function cannot return a promise");
}

function isThenable(value: unknown): boolean {
  return (typeof value === "object" || typeof value === "function") && value !== null
    && typeof (value as { then?: unknown }).then === "function";
}

function isOutOfRange(err: unknown): boolean {
  return err instanceof Error && (err as { code?: unknown }).code === "ERR_OUT_OF_RANGE";
}

// ─── Binding and rows ────────────────────────────────────────────────────────

const NO_PARAMS: readonly unknown[] = [];

/** Turn the single facade argument into `node:sqlite` call arguments. */
function bindParams(args: unknown): readonly unknown[] {
  if (args === undefined) return NO_PARAMS;
  if (Array.isArray(args)) {
    return args.includes(undefined) ? args.map((v) => (v === undefined ? null : v)) : args;
  }
  if (typeof args === "object" && args !== null && !ArrayBuffer.isView(args)) {
    const named = args as Record<string, unknown>;
    for (const key in named) {
      if (named[key] === undefined) return [withNulls(named)];
    }
    return [named];
  }
  return [args];
}

function withNulls(named: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key in named) {
    const value = named[key];
    out[key] = value === undefined ? null : value;
  }
  return out;
}

/** Plain object row; BLOBs as zero-copy `Buffer`s, BigInts as numbers. */
function normalizeRow(row: unknown): unknown {
  if (row === undefined || row === null) return undefined;
  const src = row as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key in src) {
    const value = src[key];
    if (value instanceof Uint8Array) {
      out[key] = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    } else if (typeof value === "bigint") {
      out[key] = Number(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function normalizeRows(rows: unknown[]): unknown[] {
  for (let i = 0; i < rows.length; i++) rows[i] = normalizeRow(rows[i]);
  return rows;
}

const PLAIN_SELECT = /^\s*select\b/i;

class Statement<TArgs, TRow> implements SqliteStatement<TArgs, TRow> {
  /** Only a plain SELECT is re-run after an out-of-range integer; it cannot write. */
  private readonly rereadable: boolean;

  constructor(private readonly native: NativeStatement, sql: string) {
    native.setAllowUnknownNamedParameters?.(true);
    this.rereadable = PLAIN_SELECT.test(sql) && typeof native.setReadBigInts === "function";
  }

  run(args?: TArgs): RunResult {
    try {
      const result = this.native.run(...bindParams(args));
      return typeof result.changes === "number"
        ? (result as RunResult)
        : { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
    } catch (err) {
      throw normalizeError(err);
    }
  }

  get(args?: TArgs): TRow | undefined {
    const params = bindParams(args);
    try {
      return normalizeRow(this.native.get(...params)) as TRow | undefined;
    } catch (err) {
      if (!this.rereadable || !isOutOfRange(err)) throw normalizeError(err);
      return this.withBigInts(() => normalizeRow(this.native.get(...params)) as TRow | undefined);
    }
  }

  all(args?: TArgs): TRow[] {
    const params = bindParams(args);
    try {
      return normalizeRows(this.native.all(...params)) as TRow[];
    } catch (err) {
      if (!this.rereadable || !isOutOfRange(err)) throw normalizeError(err);
      return this.withBigInts(() => normalizeRows(this.native.all(...params)) as TRow[]);
    }
  }

  *iterate(args?: TArgs): IterableIterator<TRow> {
    const params = bindParams(args);
    let yielded = false;
    try {
      for (const row of this.native.iterate(...params)) {
        yielded = true;
        yield normalizeRow(row) as TRow;
      }
      return;
    } catch (err) {
      if (yielded || !this.rereadable || !isOutOfRange(err)) throw normalizeError(err);
    }
    this.native.setReadBigInts!(true);
    try {
      for (const row of this.native.iterate(...params)) yield normalizeRow(row) as TRow;
    } catch (err) {
      throw normalizeError(err);
    } finally {
      this.native.setReadBigInts!(false);
    }
  }

  private withBigInts<T>(read: () => T): T {
    this.native.setReadBigInts!(true);
    try {
      return read();
    } catch (err) {
      throw normalizeError(err);
    } finally {
      this.native.setReadBigInts!(false);
    }
  }
}

// ─── Connection ──────────────────────────────────────────────────────────────

export interface SqliteOpenOptions {
  /** Open read-only; the file must already exist. Default false (create if missing). */
  readonly?: boolean;
}

const BEGIN: Record<TransactionMode, string> = {
  deferred: "BEGIN DEFERRED",
  immediate: "BEGIN IMMEDIATE",
  exclusive: "BEGIN EXCLUSIVE",
};
const SAVEPOINT = "memos_tx";

export class SqliteConnection {
  readonly raw: SqliteDatabase;
  /** Whether this runtime can switch SQLITE_DBCONFIG_DEFENSIVE. */
  readonly defensiveSupported: boolean;
  private readonly statements = new Map<string, SqliteStatement<unknown, unknown>>();
  /** Fallback nesting depth for runtimes without `isTransaction`. */
  private depth = 0;

  constructor(readonly filepath: string, opts: SqliteOpenOptions = {}) {
    const { DatabaseSync } = loadSqlite();
    try {
      this.raw = new DatabaseSync(filepath, {
        readOnly: opts.readonly ?? false,
        enableForeignKeyConstraints: true,
        enableDoubleQuotedStringLiterals: false,
      });
    } catch (err) {
      throw normalizeError(err);
    }
    this.defensiveSupported = this.setDefensive(true);
  }

  /** True while a transaction (or savepoint) is open on this connection. */
  get inTransaction(): boolean {
    const native = this.raw.isTransaction;
    return typeof native === "boolean" ? native : this.depth > 0;
  }

  /**
   * Switch SQLITE_DBCONFIG_DEFENSIVE (on blocks writes to `sqlite_master` even
   * with `PRAGMA writable_schema`). Returns false when the runtime cannot.
   */
  setDefensive(on: boolean): boolean {
    if (typeof this.raw.enableDefensive !== "function") return false;
    this.raw.enableDefensive(on);
    return true;
  }

  exec(sql: string): void {
    try {
      this.raw.exec(sql);
    } catch (err) {
      throw normalizeError(err);
    }
  }

  /** Prepare a statement, reusing the cached one for the same SQL text. */
  prepare<TArgs = unknown, TRow = unknown>(sql: string): SqliteStatement<TArgs, TRow> {
    let stmt = this.statements.get(sql);
    if (!stmt) {
      let native: NativeStatement;
      try {
        native = this.raw.prepare(sql);
      } catch (err) {
        throw normalizeError(err);
      }
      stmt = new Statement<unknown, unknown>(native, sql);
      this.statements.set(sql, stmt);
    }
    return stmt as SqliteStatement<TArgs, TRow>;
  }

  /**
   * Run `fn` in a transaction: `BEGIN <mode>` ... `COMMIT`, or a SAVEPOINT when
   * one is already open. Any throw rolls back (to the savepoint) and re-throws;
   * a body that returns a promise is rolled back and refused (TypeError).
   */
  transaction<T>(fn: () => T, mode: TransactionMode = "deferred"): T {
    if (this.inTransaction) return this.savepoint(fn);
    this.exec(BEGIN[mode]);
    this.depth++;
    try {
      const result = fn();
      if (isThenable(result)) throw asyncTransactionError();
      this.exec("COMMIT");
      return result;
    } catch (err) {
      // SQLite may already have rolled back on its own (e.g. SQLITE_FULL).
      if (this.inTransaction) {
        try {
          this.raw.exec("ROLLBACK");
        } catch {
          /* the original error is the one that matters */
        }
      }
      throw err;
    } finally {
      this.depth--;
    }
  }

  private savepoint<T>(fn: () => T): T {
    this.exec(`SAVEPOINT ${SAVEPOINT}`);
    this.depth++;
    try {
      const result = fn();
      if (isThenable(result)) throw asyncTransactionError();
      this.exec(`RELEASE ${SAVEPOINT}`);
      return result;
    } catch (err) {
      if (this.inTransaction) {
        try {
          this.raw.exec(`ROLLBACK TO ${SAVEPOINT}`);
          this.raw.exec(`RELEASE ${SAVEPOINT}`);
        } catch {
          /* the original error is the one that matters */
        }
      }
      throw err;
    } finally {
      this.depth--;
    }
  }

  close(): void {
    this.statements.clear();
    try {
      this.raw.close();
    } catch (err) {
      throw normalizeError(err);
    }
  }
}

/** Open a SQLite database file (or `:memory:`) through the MemOS wrapper. */
export function openSqlite(filepath: string, opts: SqliteOpenOptions = {}): SqliteConnection {
  return new SqliteConnection(filepath, opts);
}
