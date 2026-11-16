/**
 * Open and own a SQLite database handle (Node's built-in `node:sqlite`,
 * through the `SqliteConnection` wrapper in `sqlite.ts`).
 *
 * Responsibilities of this module:
 *   1. Open the file with the right pragmas (WAL, foreign keys, busy timeout).
 *   2. Register custom functions we need across the codebase (none yet, but
 *      `cosine_sim` will land in `vector.ts`).
 *   3. Provide a stable `StorageDb` facade that hides the engine from the
 *      rest of `core/`.
 *
 * This module **does not** run migrations — that's `migrator.ts`. Callers are
 * expected to open the DB, run migrations, *then* hand the DB to repos.
 */

import fs from "node:fs";
import path from "node:path";

import { rootLogger } from "../logger/index.js";
import { openSqlite, type TransactionMode } from "./sqlite.js";
import type { OpenDbOptions, StorageDb, StorageStmt } from "./types.js";

const log = rootLogger.child({ channel: "storage" });

/**
 * Page-cache size in KiB (negative = KiB). Matches the 16 MB default the
 * storage layer was tuned with; SQLite's own default is 2 MB.
 */
const CACHE_SIZE_KIB = -16000;

export function openDb(opts: OpenDbOptions): StorageDb {
  const { filepath, agent } = opts;
  const readonly = opts.readonly ?? false;
  const wal = opts.wal ?? true;
  const busyTimeoutMs = opts.busyTimeoutMs ?? 5000;
  const synchronous = opts.synchronous ?? "NORMAL";

  // Make sure the directory exists. SQLite cannot create missing parents.
  if (!readonly) {
    fs.mkdirSync(path.dirname(filepath), { recursive: true });
  }

  const conn = openSqlite(filepath, { readonly });

  // Log open with operational metadata; nothing sensitive.
  log.info("sqlite.open", {
    filepath, agent, readonly, wal, busyTimeoutMs, defensive: conn.defensiveSupported,
  });

  if (!readonly) {
    conn.exec(`PRAGMA journal_mode = ${wal ? "WAL" : "DELETE"}`);
    conn.exec(`PRAGMA synchronous = ${synchronous}`);
    conn.exec("PRAGMA foreign_keys = ON");
    conn.exec("PRAGMA temp_store = MEMORY");
    conn.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
    // Better concurrency: stop readers from blocking writers briefly.
    conn.exec("PRAGMA wal_autocheckpoint = 1000");
  } else {
    conn.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
    conn.exec("PRAGMA foreign_keys = ON");
  }
  conn.exec(`PRAGMA cache_size = ${CACHE_SIZE_KIB}`);

  let ready = false;
  let closed = false;

  function ensureOpen(): void {
    if (closed) {
      throw new Error(`[storage] operation on closed database ${filepath}`);
    }
  }

  const db: StorageDb = {
    raw: conn.raw,
    filepath,
    agent,

    isReady(): boolean {
      return ready;
    },

    close(): void {
      if (closed) return;
      closed = true;
      try {
        conn.close();
      } catch (err) {
        log.warn("sqlite.close.error", { filepath, err: serializeError(err) });
        return;
      }
      log.info("sqlite.close", { filepath, agent });
    },

    tx<T>(fn: (d: StorageDb) => T, mode?: TransactionMode): T {
      ensureOpen();
      // BEGIN/COMMIT/ROLLBACK (or a savepoint when nested) live in the wrapper.
      // We hand the same `db` back so repos compose naturally.
      return conn.transaction(() => fn(db), mode);
    },

    exec(sql: string): void {
      ensureOpen();
      conn.exec(sql);
    },

    prepare<TArgs = unknown, TRow = unknown>(sql: string): StorageStmt<TArgs, TRow> {
      ensureOpen();
      return conn.prepare<TArgs, TRow>(sql);
    },

    setDefensive(on: boolean): boolean {
      ensureOpen();
      return conn.setDefensive(on);
    },
  };

  // `markReady` is internal — only `migrator.ts` calls it after migrations
  // succeed. We expose it via a symbol-keyed back-door so it's not part of the
  // public surface but still callable within the storage module.
  (db as unknown as { [MARK_READY]: () => void })[MARK_READY] = () => {
    ready = true;
  };

  return db;
}

export const MARK_READY = Symbol.for("memos.storage.markReady");

export function markReady(db: StorageDb): void {
  const fn = (db as unknown as { [MARK_READY]: (() => void) | undefined })[MARK_READY];
  if (typeof fn === "function") fn();
}

function serializeError(err: unknown): { name: string; message: string } {
  if (err instanceof Error) return { name: err.name, message: err.message };
  return { name: "Unknown", message: String(err) };
}
