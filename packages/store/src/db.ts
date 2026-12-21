import { chmodSync } from 'node:fs';
import { createRequire } from 'node:module';
import type * as Sqlite from 'node:sqlite';
import type { DatabaseSync as DatabaseSyncType, StatementSync } from 'node:sqlite';

// `node:sqlite` is loaded through createRequire so bundlers/test runners never try to resolve it.
const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as typeof Sqlite;

export type Row = Record<string, unknown>;
export type SqlValue = string | number | bigint | null | Uint8Array;

/** Thin wrapper: every statement reads integers as bigint (exact stroops); callers convert non-amount ints. */
export class Db {
  readonly raw: DatabaseSyncType;
  private cache = new Map<string, StatementSync>();
  private depth = 0;

  constructor(path: string) {
    this.raw = new DatabaseSync(path);
    this.raw.exec('PRAGMA journal_mode = WAL');
    this.raw.exec('PRAGMA foreign_keys = ON');
    this.raw.exec('PRAGMA busy_timeout = 10000');
    this.raw.exec('PRAGMA synchronous = FULL');
  }

  private stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.raw.prepare(sql);
      s.setReadBigInts(true);
      this.cache.set(sql, s);
    }
    return s;
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  run(sql: string, ...params: SqlValue[]): { changes: number } {
    const r = this.stmt(sql).run(...params);
    return { changes: Number(r.changes) };
  }

  get<T extends Row = Row>(sql: string, ...params: SqlValue[]): T | undefined {
    return this.stmt(sql).get(...params) as T | undefined;
  }

  all<T extends Row = Row>(sql: string, ...params: SqlValue[]): T[] {
    return this.stmt(sql).all(...params) as T[];
  }

  /**
   * Run `fn` in a write transaction (BEGIN IMMEDIATE takes the write lock up front, so concurrent
   * writers in other processes serialise here instead of failing at commit). Nested calls join the outer one.
   */
  transaction<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.raw.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const out = fn();
      this.raw.exec('COMMIT');
      return out;
    } catch (e) {
      try {
        this.raw.exec('ROLLBACK');
      } catch {
        /* already rolled back */
      }
      throw e;
    } finally {
      this.depth--;
    }
  }

  close(): void {
    this.cache.clear();
    this.raw.close();
  }
}

/** Opens (or creates) a database readable by its owner only: it holds approvals, evidence and the audit log. */
export function openDb(path: string): Db {
  const db = new Db(path);
  if (path !== ':memory:' && !path.startsWith('file:')) chmodSync(path, 0o600);
  return db;
}

export const num = (v: unknown): number => Number(v);
export const str = (v: unknown): string => String(v);
export const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
