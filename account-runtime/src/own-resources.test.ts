import { describe, expect, it } from 'vitest';
import { withOwnResources } from './own-resources';

const PROJECT = 'eb652428-92ce-498e-8457-37e871c36aea';
const CONFIG = {
  name: 'cc-shop-eb652428',
  env: {
    DB: { type: 'd1' },
    KV: { type: 'kv' },
    STORAGE: { type: 'r2', name: 'uploads' },
    NOTE: { type: 'text', value: 'hello' },
  },
};

/** The account's resources, by the path they are listed at. */
function account(has: Record<string, { name?: string; title?: string; id?: string; uuid?: string }[]> = {}) {
  const made: string[] = [];
  const send = async (path: string, init?: RequestInit) => {
    const [resource = ''] = path.split('?');
    if (init?.method === 'POST') {
      made.push(`${path} ${String(init.body)}`);
      return Response.json({ result: path.startsWith('/d1') ? { uuid: 'new-db' } : { id: 'new-kv' } });
    }
    if (resource.startsWith('/r2/buckets/')) {
      return new Response('{}', { status: has[resource] ? 200 : 404 });
    }
    return Response.json({ result: has[resource] ?? [] });
  };
  return { made, send };
}

describe('withOwnResources', () => {
  it('makes what a first publish asks for, under the project’s own names', async () => {
    const { made, send } = account();
    const { env } = await withOwnResources({ config: CONFIG, projectId: PROJECT, live: null, send });
    expect(made).toEqual([
      '/d1/database {"name":"p-eb65242892ce-db"}',
      '/storage/kv/namespaces {"title":"p-eb65242892ce-kv"}',
      '/r2/buckets {"name":"p-eb65242892ce-uploads"}',
    ]);
    expect(env).toEqual({
      DB: { type: 'd1', name: 'p-eb65242892ce-db', id: 'new-db' },
      // `cf` refuses a KV binding with a name.
      KV: { type: 'kv', id: 'new-kv' },
      STORAGE: { type: 'r2', name: 'p-eb65242892ce-uploads' },
      NOTE: { type: 'text', value: 'hello' },
    });
  });

  it('finds the ones an earlier publish made', async () => {
    const { made, send } = account({
      '/d1/database': [
        { name: 'p-eb65242892ce-db-old', uuid: 'another' },
        { name: 'p-eb65242892ce-db', uuid: 'own-db' },
      ],
      '/storage/kv/namespaces': [{ title: 'p-eb65242892ce-kv', id: 'own-kv' }],
      '/r2/buckets/p-eb65242892ce-uploads': [],
    });
    const { env } = await withOwnResources({ config: CONFIG, projectId: PROJECT, live: null, send });
    expect(made).toEqual([]);
    expect([env?.DB?.id, env?.KV?.id]).toEqual(['own-db', 'own-kv']);
  });

  it('uses what the live Worker has, and asks for nothing', async () => {
    const live = {
      bindings: [
        { type: 'd1', name: 'DB', id: 'live-db' },
        { type: 'kv_namespace', name: 'KV', namespace_id: 'live-kv' },
        { type: 'r2_bucket', name: 'STORAGE', bucket_name: 'uploads' },
      ],
    };
    const send = () => Promise.reject(new Error('Nothing should be asked.'));
    const { env } = await withOwnResources({ config: CONFIG, projectId: PROJECT, live, send });
    expect(env).toMatchObject({ DB: { id: 'live-db' }, KV: { id: 'live-kv' }, STORAGE: { name: 'uploads' } });
  });

  it('takes nothing from a variable that was something else', async () => {
    const { made, send } = account();
    const live = { bindings: [{ type: 'plain_text', name: 'DB' }] };
    const config = { name: 'a', env: { DB: { type: 'd1' } } };
    const { env } = await withOwnResources({ config, projectId: PROJECT, live, send });
    expect(env?.DB).toEqual({ type: 'd1', name: 'p-eb65242892ce-db', id: 'new-db' });
    expect(made).toHaveLength(1);
  });

  it('leaves settings that name their resources as they are', async () => {
    const config = { name: 'a', env: { DB: { type: 'd1', id: 'given' }, KV: { type: 'kv', id: 'given' } } };
    const send = () => Promise.reject(new Error('Nothing should be asked.'));
    expect(await withOwnResources({ config, projectId: PROJECT, live: null, send })).toEqual(config);
  });

  it('says what the hosting service did when one can’t be made', async () => {
    const send = async () => new Response('no more databases', { status: 403 });
    await expect(withOwnResources({ config: CONFIG, projectId: PROJECT, live: null, send })).rejects.toThrow(
      'Looking for the database p-eb65242892ce-db failed (403): no more databases',
    );
  });
});
