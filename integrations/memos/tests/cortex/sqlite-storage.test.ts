/** MemOS storage on node:sqlite: wrapper semantics, pragmas, migrations and older database files. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import {
  decodeVector,
  isSqliteError,
  makeRepos,
  openDb,
  openSqlite,
  runMigrations,
  sqliteCodeName,
  withSavepoint,
  type SqliteConnection,
  type StorageDb,
} from "../../core/storage/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
/**
 * Written by the previous storage build (better-sqlite3 12.10.0, SQLite 3.53): openDb in WAL
 * mode, all 15 migrations, then one session, one episode, two traces with summary/action
 * embeddings, one policy with an embedding and one kv entry, closed cleanly.
 */
const LEGACY_FIXTURE = path.join(here, "../fixtures/memos-better-sqlite3-12.10.0.db.gz");
const FIXTURE_TIME = Date.UTC(2026, 0, 15, 12);
const fixtureVector = (seed: number) => Float32Array.from({ length: 8 }, (_, i) => (i + 1) * seed - 0.125);

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memos-sqlite-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function memory(): SqliteConnection {
  const conn = openSqlite(":memory:");
  cleanups.push(() => conn.close());
  return conn;
}

function open(filepath: string, readonly = false): StorageDb {
  const db = openDb({ filepath, agent: "cortex", readonly });
  cleanups.push(() => db.close());
  return db;
}

describe("node:sqlite wrapper", () => {
  it("answers select 1 and round-trips a BLOB as a Buffer with the same bytes", () => {
    const conn = memory();
    expect(conn.prepare<unknown, { x: number }>("select 1 as x").get()).toEqual({ x: 1 });
    conn.exec("CREATE TABLE b (id INTEGER PRIMARY KEY, v BLOB)");
    const vec = Float32Array.from([0.25, -0.5, 1.5, 3]);
    conn.prepare("INSERT INTO b (v) VALUES (?)").run(Buffer.from(vec.buffer));
    conn.prepare("INSERT INTO b (v) VALUES (@v)").run({ v: new Uint8Array([1, 2, 3]) });
    const rows = conn.prepare<unknown, { v: Buffer }>("SELECT v FROM b ORDER BY id").all();
    expect(Buffer.isBuffer(rows[0]!.v)).toBe(true);
    expect(Array.from(decodeVector(rows[0]!.v)!)).toEqual([0.25, -0.5, 1.5, 3]);
    expect([...rows[1]!.v]).toEqual([1, 2, 3]);
  });

  it("returns plain rows and binds arrays, single values and named objects like before", () => {
    const conn = memory();
    conn.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT, b INTEGER)");
    const named = conn.prepare("INSERT INTO t (a, b) VALUES (@a, @b)");
    // Unknown keys are ignored and undefined binds NULL.
    expect(named.run({ a: "x", b: 1, extra: "ignored" } as never)).toEqual({ changes: 1, lastInsertRowid: 1 });
    expect(named.run({ a: undefined, b: 2 } as never).lastInsertRowid).toBe(2);
    const positional = conn.prepare<readonly unknown[]>("INSERT INTO t (a, b) VALUES (?, ?)");
    expect(positional.run(["y", 3]).changes).toBe(1);
    expect(positional.run(["z", undefined]).lastInsertRowid).toBe(4);
    const row = conn.prepare<string, { id: number; a: string }>("SELECT id, a FROM t WHERE a = ?").get("y");
    expect(row).toEqual({ id: 3, a: "y" });
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
    expect(conn.prepare("SELECT a FROM t WHERE b = 2").get()).toEqual({ a: null });
    expect(conn.prepare("SELECT b FROM t WHERE id = 4").get()).toEqual({ b: null });
    expect(conn.prepare("SELECT id FROM t WHERE id = -1").get()).toBeUndefined();
    const ids = conn.prepare<readonly number[], { id: number }>("SELECT id FROM t WHERE id IN (?, ?) ORDER BY id").all([1, 4]);
    expect(ids).toEqual([{ id: 1 }, { id: 4 }]);
    expect([...conn.prepare<unknown, { id: number }>("SELECT id FROM t ORDER BY id").iterate()].map((r) => r.id))
      .toEqual([1, 2, 3, 4]);
    expect(conn.prepare("UPDATE t SET b = 0").run()).toEqual({ changes: 4, lastInsertRowid: 4 });
  });

  it("reuses one prepared statement per SQL text", () => {
    const conn = memory();
    expect(conn.prepare("select 1 as x")).toBe(conn.prepare("select 1 as x"));
  });

  it("reads integers beyond 2^53 as lossy numbers instead of throwing", () => {
    const conn = memory();
    const sql = "SELECT 9007199254740993 AS v";
    expect(conn.prepare(sql).get()).toEqual({ v: 9007199254740992 });
    expect(conn.prepare(sql).all()).toEqual([{ v: 9007199254740992 }]);
    expect([...conn.prepare(sql).iterate()]).toEqual([{ v: 9007199254740992 }]);
    // The statement goes back to plain numbers afterwards.
    expect(conn.prepare("SELECT 7 AS v").get()).toEqual({ v: 7 });
  });

  it("names engine errors by SQLite result code", () => {
    const conn = memory();
    conn.exec("CREATE TABLE u (k TEXT UNIQUE, n INTEGER NOT NULL)");
    conn.prepare("INSERT INTO u VALUES (?, ?)").run(["a", 1]);
    let error: unknown;
    try {
      conn.prepare("INSERT INTO u VALUES (?, ?)").run(["a", 2]);
    } catch (err) {
      error = err;
    }
    expect(isSqliteError(error)).toBe(true);
    expect(error).toMatchObject({ code: "SQLITE_CONSTRAINT_UNIQUE", errcode: 2067 });
    expect((error as Error).message).toMatch(/UNIQUE constraint failed: u\.k/);
    expect(() => conn.prepare("INSERT INTO u VALUES ('b', NULL)").run()).toThrow(
      expect.objectContaining({ code: "SQLITE_CONSTRAINT_NOTNULL" }),
    );
    expect(() => conn.exec("SELEC nonsense")).toThrow(expect.objectContaining({ code: "SQLITE_ERROR" }));
    expect(() => conn.prepare("SELECT * FROM missing_table")).toThrow(expect.objectContaining({ code: "SQLITE_ERROR" }));
    expect(sqliteCodeName(5)).toBe("SQLITE_BUSY");
    expect(sqliteCodeName(517)).toBe("SQLITE_BUSY_SNAPSHOT");
    expect(sqliteCodeName(1555)).toBe("SQLITE_CONSTRAINT_PRIMARYKEY");
    expect(isSqliteError(new Error("plain"))).toBe(false);
  });

  it("commits, rolls back on throw and nests with savepoints", () => {
    const conn = memory();
    conn.exec("CREATE TABLE n (v INTEGER)");
    const insert = conn.prepare<number>("INSERT INTO n VALUES (?)");
    const values = () => conn.prepare<unknown, { v: number }>("SELECT v FROM n ORDER BY v").all().map((r) => r.v);

    expect(conn.transaction(() => { insert.run(1); return "done"; })).toBe("done");
    expect(conn.inTransaction).toBe(false);
    expect(() => conn.transaction(() => { insert.run(2); throw new Error("boom"); })).toThrow("boom");
    expect(conn.inTransaction).toBe(false);
    expect(values()).toEqual([1]);

    conn.transaction(() => {
      insert.run(3);
      expect(conn.inTransaction).toBe(true);
      expect(() => conn.transaction(() => { insert.run(4); throw new Error("inner"); })).toThrow("inner");
      conn.transaction(() => insert.run(5));
    }, "immediate");
    expect(values()).toEqual([1, 3, 5]);

    expect(() => conn.transaction(() => {
      insert.run(6);
      conn.transaction(() => insert.run(7));
      throw new Error("outer");
    }, "exclusive")).toThrow("outer");
    expect(values()).toEqual([1, 3, 5]);
  });

  it("refuses a transaction body that returns a promise and keeps nothing it wrote", async () => {
    const conn = memory();
    conn.exec("CREATE TABLE p (v INTEGER)");
    const insert = conn.prepare<number>("INSERT INTO p VALUES (?)");
    const values = () => conn.prepare<unknown, { v: number }>("SELECT v FROM p ORDER BY v").all().map((r) => r.v);
    let pending: Promise<void> | undefined;
    const asyncBody = (v: number) => () => {
      pending = (async () => { insert.run(v); })();
      return pending;
    };

    expect(() => conn.transaction(asyncBody(1))).toThrow(TypeError);
    expect(() => conn.transaction(asyncBody(2))).toThrow("Transaction function cannot return a promise");
    expect(conn.inTransaction).toBe(false);
    expect(values()).toEqual([]);

    conn.transaction(() => {
      insert.run(3);
      expect(() => conn.transaction(asyncBody(4))).toThrow("Transaction function cannot return a promise");
      expect(conn.inTransaction).toBe(true);
    });
    expect(values()).toEqual([3]);
    await pending;
  });

  it("keeps StorageDb.tx and withSavepoint composable", () => {
    const db = open(":memory:");
    db.exec("CREATE TABLE s (v INTEGER)");
    const insert = db.prepare<{ v: number }>("INSERT INTO s VALUES (@v)");
    withSavepoint(db, "outer_sp", () => {
      insert.run({ v: 1 });
      expect(() => db.tx(() => { insert.run({ v: 2 }); throw new Error("nested"); })).toThrow("nested");
      db.tx((inner) => inner.prepare<{ v: number }>("INSERT INTO s VALUES (@v)").run({ v: 3 }), "deferred");
    });
    expect(db.prepare<unknown, { v: number }>("SELECT v FROM s ORDER BY v").all()).toEqual([{ v: 1 }, { v: 3 }]);
  });

  it("switches defensive mode where the runtime can", () => {
    const conn = memory();
    conn.exec("CREATE TABLE d (a)");
    const poke = () => conn.exec("PRAGMA writable_schema = ON; UPDATE sqlite_master SET sql = sql WHERE name = 'd'; PRAGMA writable_schema = OFF");
    if (conn.defensiveSupported) {
      expect(poke).toThrow(/may not be modified/);
      expect(conn.setDefensive(false)).toBe(true);
      expect(poke).not.toThrow();
      conn.setDefensive(true);
      expect(poke).toThrow(/may not be modified/);
    } else {
      // Older Node 22 has no switch; SQLite keeps its default (off) and migrations still run.
      expect(conn.setDefensive(true)).toBe(false);
      expect(poke).not.toThrow();
    }
  });
});

describe("openDb on node:sqlite", () => {
  it("applies the same pragmas and the full migration set", () => {
    const file = path.join(tempDir(), "data", "memos.db");
    const db = open(file);
    // A PRAGMA answers in one column whose name is not always the pragma name
    // (busy_timeout answers as "timeout"), so read the single value by position.
    const pragma = (name: string) => Object.values(db.prepare<unknown, Record<string, unknown>>(`PRAGMA ${name}`).get()!)[0];
    expect(pragma("journal_mode")).toBe("wal");
    expect(pragma("foreign_keys")).toBe(1);
    expect(pragma("busy_timeout")).toBe(5000);
    expect(pragma("synchronous")).toBe(1);
    expect(pragma("temp_store")).toBe(2);
    expect(pragma("wal_autocheckpoint")).toBe(1000);
    expect(pragma("cache_size")).toBe(-16000);
    const first = runMigrations(db);
    expect(first.applied.length).toBe(first.total);
    expect(db.isReady()).toBe(true);
    expect(runMigrations(db).applied).toEqual([]);
    expect(pragma("integrity_check")).toBe("ok");
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("opens read-only only when the file exists and refuses writes", () => {
    const dir = tempDir();
    expect(() => openDb({ filepath: path.join(dir, "absent.db"), agent: "cortex", readonly: true }))
      .toThrow(expect.objectContaining({ code: "SQLITE_CANTOPEN" }));
    const file = path.join(dir, "memos.db");
    const writer = open(file);
    runMigrations(writer);
    writer.close();
    const reader = open(file, true);
    expect(reader.prepare<unknown, { n: number }>("SELECT count(*) AS n FROM schema_migrations").get()!.n).toBeGreaterThan(0);
    expect(() => reader.exec("DELETE FROM kv")).toThrow(expect.objectContaining({ code: "SQLITE_READONLY" }));
  });
});

describe("a database written by the previous better-sqlite3 storage", () => {
  function legacyCopy(): string {
    const dir = tempDir();
    const file = path.join(dir, "memos.db");
    fs.writeFileSync(file, zlib.gunzipSync(fs.readFileSync(LEGACY_FIXTURE)));
    return file;
  }

  it("opens unchanged, needs no migration and reads every stored value", () => {
    const db = open(legacyCopy());
    const result = runMigrations(db);
    expect(result.applied).toEqual([]);
    expect(result.skipped).toBe(result.total);
    expect(db.prepare<unknown, { n: number }>("SELECT count(*) AS n FROM schema_migrations").get()).toEqual({ n: 15 });
    expect(db.prepare<unknown, { integrity_check: string }>("PRAGMA integrity_check").get())
      .toEqual({ integrity_check: "ok" });

    const repos = makeRepos(db);
    const first = repos.traces.getById("fx-trace-1" as never)!;
    expect(first).toMatchObject({ userText: "Fixture question 1 about the storage backup", ts: FIXTURE_TIME + 1000 });
    expect(Array.from(first.vecSummary!)).toEqual(Array.from(fixtureVector(1)));
    expect(Array.from(first.vecAction!)).toEqual(Array.from(fixtureVector(-1)));
    expect(repos.traces.getById("fx-trace-2" as never)!.vecAction).toBeNull();
    expect(Array.from(repos.policies.getById("fx-policy" as never)!.vec!)).toEqual(Array.from(fixtureVector(3)));
    expect(repos.kv.get("fixture.key", null)).toEqual({ written: "better-sqlite3" });

    const hits = repos.traces.searchByVector(fixtureVector(2), 1);
    expect(hits[0]?.id).toBe("fx-trace-2");
    expect(repos.traces.searchByText("storage backup", 5).map((hit) => hit.id).sort())
      .toEqual(["fx-trace-1", "fx-trace-2"]);
  });

  it("accepts new writes that the old rows and indexes see", () => {
    const file = legacyCopy();
    const db = open(file);
    runMigrations(db);
    const repos = makeRepos(db);
    const base = repos.traces.getById("fx-trace-1" as never)!;
    db.tx(() => repos.traces.insert({
      ...base, id: "fx-trace-3" as never, ts: (FIXTURE_TIME + 3000) as never,
      userText: "A newer storage backup question", vecSummary: fixtureVector(4), vecAction: null,
    }));
    repos.kv.set("fixture.key", { written: "node:sqlite" });
    db.close();

    const reopened = open(file, true);
    const again = makeRepos(reopened);
    expect(Array.from(again.traces.getById("fx-trace-3" as never)!.vecSummary!)).toEqual(Array.from(fixtureVector(4)));
    expect(again.traces.searchByText("newer storage", 5).map((hit) => hit.id)).toEqual(["fx-trace-3"]);
    expect(again.kv.get("fixture.key", null)).toEqual({ written: "node:sqlite" });
    expect(reopened.prepare<unknown, { n: number }>("SELECT count(*) AS n FROM traces").get()).toEqual({ n: 3 });
  });
});
