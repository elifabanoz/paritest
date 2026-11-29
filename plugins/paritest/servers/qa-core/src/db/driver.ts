// The only module that knows about node:sqlite. Everything else talks to SqlDatabase,
// so swapping the SQLite driver later means changing this file only.
import { createRequire } from 'node:module';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { installSqliteWarningFilter } from '../sqlite-warning.js';

export type SqlValue = null | number | bigint | string | Uint8Array;
export type SqlParams = Readonly<Record<string, SqlValue>> | readonly SqlValue[];

export interface RunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface SqlDatabase {
  readonly path: string;
  exec(sql: string): void;
  run(sql: string, params?: SqlParams): RunResult;
  get<T>(sql: string, params?: SqlParams): T | undefined;
  all<T>(sql: string, params?: SqlParams): T[];
  /** Runs fn in a write transaction (BEGIN IMMEDIATE); nested calls use savepoints. */
  transaction<T>(fn: () => T): T;
  pragma(statement: string): unknown;
  close(): void;
}

export interface OpenOptions {
  busyTimeoutMs?: number;
}

export const DEFAULT_BUSY_TIMEOUT_MS = 5000;

const nodeRequire = createRequire(import.meta.url);

function loadDatabaseSync(): typeof DatabaseSync {
  installSqliteWarningFilter();
  return (nodeRequire('node:sqlite') as typeof import('node:sqlite')).DatabaseSync;
}

class NodeSqliteDatabase implements SqlDatabase {
  readonly path: string;
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private depth = 0;

  constructor(path: string, options: OpenOptions) {
    const DatabaseSyncCtor = loadDatabaseSync();
    this.path = path;
    this.db = new DatabaseSyncCtor(path);
    const busy = Math.max(0, Math.trunc(options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS));
    // busy_timeout first, so that switching to WAL also waits on a locked file.
    this.db.exec(`PRAGMA busy_timeout = ${busy}`);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.db.exec('PRAGMA foreign_keys = ON');
  }

  private statement(sql: string): StatementSync {
    let stmt = this.statements.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this.statements.set(sql, stmt);
    }
    return stmt;
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  run(sql: string, params?: SqlParams): RunResult {
    const stmt = this.statement(sql);
    const r = Array.isArray(params) ? stmt.run(...(params as SqlValue[])) : params ? stmt.run(params as Record<string, SqlValue>) : stmt.run();
    return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
  }

  get<T>(sql: string, params?: SqlParams): T | undefined {
    const stmt = this.statement(sql);
    const row = Array.isArray(params) ? stmt.get(...(params as SqlValue[])) : params ? stmt.get(params as Record<string, SqlValue>) : stmt.get();
    return row as T | undefined;
  }

  all<T>(sql: string, params?: SqlParams): T[] {
    const stmt = this.statement(sql);
    const rows = Array.isArray(params) ? stmt.all(...(params as SqlValue[])) : params ? stmt.all(params as Record<string, SqlValue>) : stmt.all();
    return rows as T[];
  }

  transaction<T>(fn: () => T): T {
    const savepoint = `sp_${this.depth}`;
    this.db.exec(this.depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
    this.depth++;
    try {
      const result = fn();
      this.depth--;
      this.db.exec(this.depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`);
      return result;
    } catch (err) {
      this.depth--;
      if (this.depth === 0) {
        this.db.exec('ROLLBACK');
      } else {
        this.db.exec(`ROLLBACK TO ${savepoint}`);
        this.db.exec(`RELEASE ${savepoint}`);
      }
      throw err;
    }
  }

  pragma(statement: string): unknown {
    const row = this.db.prepare(`PRAGMA ${statement}`).get() as Record<string, unknown> | undefined;
    return row ? Object.values(row)[0] : undefined;
  }

  close(): void {
    this.statements.clear();
    if (this.db.isOpen) this.db.close();
  }
}

export function openDatabase(path: string, options: OpenOptions = {}): SqlDatabase {
  return new NodeSqliteDatabase(path, options);
}
