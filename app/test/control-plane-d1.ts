import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type * as NodeSqlite from 'node:sqlite';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { vi } from 'vitest';
import { createAuthSession } from '~/lib/.server/auth';

type ControlPlaneTestDatabase = { database: DatabaseSync; db: D1Database };

const require = createRequire(import.meta.url);
const sqlite: typeof NodeSqlite = require('node:sqlite');

/** An in-memory control-plane database with every migration applied, behind the D1 API CloudChef uses. */
export function controlPlaneDatabase(): ControlPlaneTestDatabase {
  const database = new sqlite.DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON;');
  for (const migration of readdirSync('migrations').sort()) {
    database.exec(readFileSync(join('migrations', migration), 'utf8'));
  }
  return { database, db: new SqliteD1Database(database) };
}

/**
 * `db`, running `beforePrepare` with each statement's SQL before preparing it: for a test that makes
 * something happen just before a given statement (another request's write, or the Worker stopping by
 * throwing).
 */
export function withStatementHook(db: D1Database, beforePrepare: (query: string) => void): D1Database {
  return {
    prepare: (query) => {
      beforePrepare(query);
      return db.prepare(query);
    },
    batch: (statements) => db.batch(statements),
    exec: (query) => db.exec(query),
    withSession: (constraintOrBookmark) => db.withSession(constraintOrBookmark),
    dump: () => db.dump(),
  };
}

/** An Env with only the bindings a handler under test reads. */
export function envWith(bindings: Partial<Env>): Env {
  // SAFETY: each test passes every binding the code under test reads; the rest are never touched.
  return bindings as Env;
}

/** The session cookie of a sign-in made `ago` milliseconds before now. */
export async function sessionCookieSignedInBefore(env: Env, userId: string, ago: number): Promise<string> {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - ago });
  try {
    const { cookie } = await createAuthSession(env, userId, new Request('https://cloudchef.build/'));
    return cookie.split(';')[0];
  } finally {
    vi.useRealTimers();
  }
}

/**
 * A CloudChef user who signed in with Google or an emailed link before: their email proven, no Cloudflare
 * login. Signing in that way makes a new account only for an invited address, so tests start from this.
 */
export async function createProvenEmailUser(
  db: D1Database,
  email: string,
): Promise<{ id: string; name: string; email: string; image: null }> {
  const id = crypto.randomUUID();
  const address = email.trim().toLowerCase();
  const name = address.split('@')[0];
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO "user" (id, name, email, emailVerified, image, createdAt, updatedAt, email_proven_at)
       VALUES (?, ?, ?, 1, NULL, ?, ?, ?)`,
    )
    .bind(id, name, address, now, now, now)
    .run();
  return { id, name, email: address, image: null };
}

/**
 * A space with `adminId` as its admin and no Cloudflare account yet, as spaces made beside a person's own were:
 * none is made that way any more, and the ones there are carry on. Its id.
 */
export async function createSpace(db: D1Database, adminId: string, name: string): Promise<string> {
  const orgId = crypto.randomUUID();
  const now = Date.now();
  await db.batch([
    db
      .prepare('INSERT INTO organizations (id, name, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(orgId, name, adminId, now, now),
    db
      .prepare("INSERT INTO organization_members (org_id, user_id, role, joined_at) VALUES (?, ?, 'admin', ?)")
      .bind(orgId, adminId, now),
  ]);
  return orgId;
}

function result<T>(results: T[], changes = 0): D1Result<T> {
  return {
    success: true,
    results,
    meta: {
      duration: 0,
      size_after: 0,
      rows_read: results.length,
      rows_written: changes,
      last_row_id: 0,
      changed_db: changes > 0,
      changes,
    },
  };
}

class SqliteD1Statement implements D1PreparedStatement {
  constructor(
    private readonly database: DatabaseSync,
    private readonly sql: string,
    private readonly values: SQLInputValue[] = [],
  ) {}

  bind(...values: SQLInputValue[]): D1PreparedStatement {
    return new SqliteD1Statement(this.database, this.sql, values);
  }

  async first<T>(colName?: string): Promise<T | null> {
    const row = this.database.prepare(this.sql).get(...this.values);
    if (row === undefined) {
      return null;
    }
    // SAFETY: test doubles read rows of the shape each query selects, which the caller names as T.
    return (colName === undefined ? row : row[colName]) as T;
  }

  async run<T>(): Promise<D1Result<T>> {
    const { changes } = this.database.prepare(this.sql).run(...this.values);
    return result<T>([], Number(changes));
  }

  async all<T>(): Promise<D1Result<T>> {
    // SAFETY: as in `first`, rows have the shape the query selects, which the caller names as T.
    return result(this.database.prepare(this.sql).all(...this.values) as T[]);
  }

  async runInBatch<T>(): Promise<D1Result<T>> {
    if (/^\s*(SELECT|WITH)\b/i.test(this.sql) || /\bRETURNING\b/i.test(this.sql)) {
      return this.all<T>();
    }
    return this.run<T>();
  }

  raw<T = unknown[]>(options: { columnNames: true }): Promise<[string[], ...T[]]>;
  raw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]>;
  async raw(): Promise<never> {
    throw new Error('raw() is not part of the control-plane test database.');
  }
}

class SqliteD1Database implements D1Database {
  constructor(private readonly database: DatabaseSync) {}

  prepare(query: string): D1PreparedStatement {
    return new SqliteD1Statement(this.database, query);
  }

  /** As D1 runs a batch: in one transaction, returning rows for SELECT/RETURNING statements and changes for writes. */
  async batch<T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const results: D1Result<T>[] = [];
    this.database.exec('BEGIN');
    try {
      for (const statement of statements) {
        results.push(
          statement instanceof SqliteD1Statement ? await statement.runInBatch<T>() : await statement.run<T>(),
        );
      }
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
    this.database.exec('COMMIT');
    return results;
  }

  async exec(query: string): Promise<D1ExecResult> {
    this.database.exec(query);
    return { count: 1, duration: 0 };
  }

  withSession(): D1DatabaseSession {
    return {
      prepare: (query: string) => this.prepare(query),
      batch: <T>(statements: D1PreparedStatement[]) => this.batch<T>(statements),
      getBookmark: () => null,
    };
  }

  async dump(): Promise<ArrayBuffer> {
    throw new Error('dump() is not part of the control-plane test database.');
  }
}
