/** Minimum D1 query surface for read-only helpers, satisfied by both `D1Database` and `D1DatabaseSession`. */
export type D1ReadClient = Pick<D1Database, 'prepare' | 'batch'>;

/**
 * Opens a read-replicated D1 session (`first-unconstrained`) so globally distributed public SSR pages
 * and read-only MCP/showcase queries hit the nearest Cloudflare D1 read replica instead of crossing
 * to the primary region. Falls back cleanly to `db` if a minimal test double throws on `withSession`.
 */
export function readOnlyDb(db: D1Database): D1ReadClient {
  try {
    return db.withSession('first-unconstrained');
  } catch {
    return db;
  }
}
