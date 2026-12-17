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

  it('asks for nothing the live Worker has, whatever the settings call it', async () => {
    const env = {
      ...CONFIG.env,
      OLD: { type: 'r2', name: 'shop-media' },
      UNNAMED: { type: 'r2' },
      JOBS: { type: 'queue', name: 'emails' },
      FLOW: { type: 'workflow', name: 'orders' },
    };
    const live = {
      bindings: [
        { type: 'd1', name: 'DB', id: 'live-db' },
        { type: 'kv_namespace', name: 'KV', namespace_id: 'live-kv' },
        { type: 'r2_bucket', name: 'STORAGE', bucket_name: 'p-eb65242892ce-uploads' },
        // A bucket from before projects had names of their own.
        { type: 'r2_bucket', name: 'OLD', bucket_name: 'shop-media' },
        { type: 'r2_bucket', name: 'UNNAMED', bucket_name: 'shop-more' },
        { type: 'queue', name: 'JOBS', queue_name: 'p-eb65242892ce-emails' },
      ],
    };
    const send = () => Promise.reject(new Error('Nothing should be asked.'));
    const published = await withOwnResources({ config: { ...CONFIG, env }, projectId: PROJECT, live, send });
    expect(published.env).toEqual({
      DB: { type: 'd1', name: 'p-eb65242892ce-db', id: 'live-db' },
      KV: { type: 'kv', id: 'live-kv' },
      STORAGE: { type: 'r2', name: 'p-eb65242892ce-uploads' },
      NOTE: { type: 'text', value: 'hello' },
      OLD: { type: 'r2', name: 'shop-media' },
      UNNAMED: { type: 'r2', name: 'shop-more' },
      JOBS: { type: 'queue', name: 'p-eb65242892ce-emails' },
      FLOW: { type: 'workflow', name: 'p-eb65242892ce-orders' },
    });
  });

  it('makes a bucket of its own when the settings name another than the live one', async () => {
    const { made, send } = account();
    const live = { bindings: [{ type: 'r2_bucket', name: 'FILES', bucket_name: 'shop-media' }] };
    const config = { name: 'a', env: { FILES: { type: 'r2', name: 'New Media' } } };
    const { env } = await withOwnResources({ config, projectId: PROJECT, live, send });
    expect(env?.FILES?.name).toBe('p-eb65242892ce-new-media');
    expect(made).toEqual(['/r2/buckets {"name":"p-eb65242892ce-new-media"}']);
  });

  it('names a Workflow the same where it is bound and where it is exported', async () => {
    const send = () => Promise.reject(new Error('Nothing should be asked.'));
    const config = {
      name: 'a',
      env: { FLOW: { type: 'workflow', name: 'orders', exportName: 'Orders' } },
      exports: { Orders: { type: 'workflow', name: 'orders' }, Room: { type: 'durable-object', storage: 'sqlite' } },
    };
    const first = await withOwnResources({ config, projectId: PROJECT, live: null, send });
    expect(first).toEqual({
      name: 'a',
      env: { FLOW: { type: 'workflow', name: 'p-eb65242892ce-orders', exportName: 'Orders' } },
      exports: {
        Orders: { type: 'workflow', name: 'p-eb65242892ce-orders' },
        Room: { type: 'durable-object', storage: 'sqlite' },
      },
    });
    const named = (workflow_name: string) => ({ bindings: [{ type: 'workflow', name: 'FLOW', workflow_name }] });
    const again = { config, projectId: PROJECT, send };
    expect(await withOwnResources({ ...again, live: named('p-eb65242892ce-orders') })).toEqual(first);
    // One from before projects had names of their own.
    expect(await withOwnResources({ ...again, live: named('orders') })).toEqual(config);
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
