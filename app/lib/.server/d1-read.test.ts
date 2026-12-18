import { describe, expect, it, vi } from 'vitest';
import { controlPlaneDatabase } from '~/test/control-plane-d1';
import { readOnlyDb } from './d1-read';

describe('readOnlyDb', () => {
  it('opens a first-unconstrained D1 session for read-replica routing', async () => {
    const { db } = controlPlaneDatabase();
    const spy = vi.spyOn(db, 'withSession');
    const session = readOnlyDb(db);
    expect(spy).toHaveBeenCalledWith('first-unconstrained');
    const row = await session.prepare('SELECT 1 AS ok').first<{ ok: number }>();
    expect(row).toEqual({ ok: 1 });
  });

  it('falls back to the primary D1 handle if a test double throws on withSession', () => {
    const { db } = controlPlaneDatabase();
    vi.spyOn(db, 'withSession').mockImplementation(() => {
      throw new Error('sessions unsupported');
    });
    expect(readOnlyDb(db)).toBe(db);
  });
});
