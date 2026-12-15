import { afterEach, describe, expect, test, vi } from 'vitest';
import { CloudflareAccountApiError, MAX_WORKER_LOG_LIMIT, UserCloudflareAccountApi } from './user-account-api';

/** The account API, sending through `request` as the global fetch. */
function accountApi(accountId: string, token: string, request: typeof fetch, refresh?: () => Promise<string>) {
  vi.stubGlobal('fetch', request);
  return new UserCloudflareAccountApi(accountId, token, refresh);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('UserCloudflareAccountApi', () => {
  test("reads the resources a Worker binds from its settings, and none for a Worker that's gone", async () => {
    const request = vi.fn<typeof fetch>(async (input) =>
      String(input).endsWith('/workers/scripts/shop/settings')
        ? Response.json({
            success: true,
            result: {
              bindings: [
                { type: 'd1', name: 'DB', id: 'db-1' },
                { type: 'kv_namespace', name: 'CACHE', namespace_id: 'kv-1' },
                { type: 'r2_bucket', name: 'FILES', bucket_name: 'shop-files' },
                { type: 'queue', name: 'ORDERS', queue_name: 'orders' },
                { type: 'vectorize', name: 'SEARCH', index_name: 'shop-search' },
                { type: 'hyperdrive', name: 'PG', id: 'hd-1' },
                { type: 'plain_text', name: 'MODE', text: 'live' },
                { type: 'durable_object_namespace', name: 'ROOM', class_name: 'Room' },
              ],
            },
          })
        : Response.json({ success: false, errors: [{ code: 10007, message: 'not found' }] }, { status: 404 }),
    );
    const api = accountApi('account-1', 'user-token', request);

    expect(await api.workerBindings('shop')).toEqual([
      { kind: 'd1', id: 'db-1' },
      { kind: 'kv', id: 'kv-1' },
      { kind: 'r2', bucket: 'shop-files' },
      { kind: 'queue', name: 'orders' },
      { kind: 'vectorize', name: 'shop-search' },
      { kind: 'hyperdrive', id: 'hd-1' },
    ]);
    expect(await api.workerBindings('gone')).toBeNull();
  });

  test('lists queues with the Workers that send to and read from them, across pages', async () => {
    const pages = [
      [{ queue_id: 'q-1', queue_name: 'orders', producers: [{ script: 'shop' }], consumers: [{ script: 'worker' }] }],
      [{ queue_id: 'q-2', queue_name: 'events', producers: [{ script: 'shop' }, { script: 'shop' }] }],
    ];
    const request = vi.fn<typeof fetch>(async (input) => {
      const page = Number(new URL(String(input)).searchParams.get('page'));
      return Response.json({ success: true, result: pages[page - 1], result_info: { total_pages: 2 } });
    });
    const api = accountApi('account-1', 'user-token', request);

    expect(await api.listQueues()).toEqual([
      { id: 'q-1', name: 'orders', workers: ['shop', 'worker'] },
      { id: 'q-2', name: 'events', workers: ['shop'] },
    ]);
    expect(String(request.mock.calls[0]?.[0])).toContain('/accounts/account-1/queues?page=1&per_page=100');
  });

  test('paginates active account zones across multiple pages instead of stopping at 50', async () => {
    const pages = [
      [{ id: 'z-1', name: 'first.example', status: 'active' }],
      [{ id: 'z-51', name: 'fiftyfirst.example', status: 'active' }],
    ];
    const request = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get('page'));
      return Response.json({ success: true, result: pages[page - 1], result_info: { total_pages: 2 } });
    });
    const api = accountApi('account-1', 'user-token', request);

    expect(await api.listAccountZones()).toEqual([
      { id: 'z-1', name: 'first.example', status: 'active' },
      { id: 'z-51', name: 'fiftyfirst.example', status: 'active' },
    ]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(String(request.mock.calls[0]?.[0])).toContain(
      '/client/v4/zones?account.id=account-1&status=active&page=1&per_page=50',
    );
    expect(String(request.mock.calls[1]?.[0])).toContain('page=2&per_page=50');
  });

  test('queries Worker logs up to MAX_WORKER_LOG_LIMIT without clamping at 200 and rejects out-of-range limits', async () => {
    const request = vi.fn<typeof fetch>(async () =>
      Response.json({ success: true, result: { events: { events: [] } } }),
    );
    const api = accountApi('account-1', 'user-token', request);

    await api.queryWorkerLogs({ scriptName: 'shop', sinceMs: 60_000, limit: 500 });
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject({ limit: 500 });

    await expect(
      api.queryWorkerLogs({ scriptName: 'shop', sinceMs: 60_000, limit: MAX_WORKER_LOG_LIMIT + 1 }),
    ).rejects.toThrow(CloudflareAccountApiError);
    await expect(api.queryWorkerLogs({ scriptName: 'shop', sinceMs: 60_000, limit: 0 })).rejects.toThrow(
      CloudflareAccountApiError,
    );
  });

  test('paginates Durable Object namespaces across pages when deploying the account runtime Worker', async () => {
    const versionId = '11111111-1111-4111-8111-111111111111';
    const request = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (init?.method === 'PUT' && url.includes('/workers/scripts/cloudchef-account-test')) {
        return Response.json({ success: true, result: { id: 'cloudchef-account-test', etag: 'etag-1' } });
      }
      if (url.endsWith('/deployments')) {
        return Response.json({
          success: true,
          result: {
            deployments: [
              {
                id: 'dep-1',
                created_on: '2026-01-01T00:00:00Z',
                versions: [{ percentage: 100, version_id: versionId }],
              },
            ],
          },
        });
      }
      if (url.endsWith(`/versions/${versionId}`)) {
        return Response.json({ success: true, result: { id: versionId, resources: { script: { etag: 'etag-1' } } } });
      }
      if (url.includes('/workers/durable_objects/namespaces')) {
        const page = Number(new URL(url).searchParams.get('page'));
        return Response.json({
          success: true,
          result:
            page === 1
              ? [{ id: 'ns-other', script: 'other-worker', class: 'Other', use_sqlite: true }]
              : [{ id: 'ns-builder', script: 'cloudchef-account-test', class: 'ProjectBuilder', use_sqlite: true }],
          result_info: { total_pages: 2 },
        });
      }
      return new Response('unexpected', { status: 500 });
    });
    const api = accountApi('account-1', 'user-token', request);

    const deployed = await api.deployAccountRuntimeWorker({
      workerName: 'cloudchef-account-test',
      source: 'export default {}',
      controlPlaneSecret: 's'.repeat(32),
      runtimeVersion: 'a'.repeat(64),
      connectionId: 'conn-1',
      connectionGeneration: 1,
    });
    expect(deployed).toEqual({ builderNamespaceId: 'ns-builder' });
    const nsCalls = request.mock.calls.filter(([url]) => String(url).includes('/workers/durable_objects/namespaces'));
    expect(nsCalls).toHaveLength(2);
    expect(String(nsCalls[1]?.[0])).toContain('page=2&per_page=1000');
  });

  test('reads the workspace Containers entitlement from the account capability endpoint', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ success: true, result: { limits: { total_vcpu: 1500 }, locations: [] } }));

    await expect(accountApi('account-1', 'user-token', request).readWorkspaceContainersEntitlement()).resolves.toEqual({
      status: 'entitled',
    });
    expect(request).toHaveBeenCalledWith(
      'https://api.cloudflare.com/client/v4/accounts/account-1/containers/me',
      expect.objectContaining({
        method: 'GET',
        redirect: 'manual',
        headers: expect.objectContaining({ authorization: 'Bearer user-token' }),
      }),
    );
  });

  test('reports the plan requirement and the upgrade destination Cloudflare names', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json(
        {
          error:
            'Unauthorized: You do not have access to Cloudflare Containers. Deploying containers requires the Workers Paid plan. Upgrade your plan at https://dash.cloudflare.com/?to=/:account/workers/plans',
        },
        { status: 401 },
      ),
    );

    await expect(accountApi('account-1', 'user-token', request).readWorkspaceContainersEntitlement()).resolves.toEqual({
      status: 'plan_required',
      message: expect.stringContaining('Workers Paid plan'),
      upgradeUrl: 'https://dash.cloudflare.com/?to=/:account/workers/plans',
    });
  });

  test('does not read a missing Containers scope as a missing plan', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: 'Unauthorized: Account is not authorized' }, { status: 401 }));

    await expect(accountApi('account-1', 'user-token', request).readWorkspaceContainersEntitlement()).resolves.toEqual({
      status: 'undetermined',
      reason:
        'Cloudflare refused the Containers capability check. status=401 codes=none wording="Unauthorized: Account is not authorized"',
    });
  });

  test('keeps credential-shaped text out of the refusal it records', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json(
        {
          error:
            'Refused for account 023e105f4ecef8ad9ca31a8372d0c353 (request 7f3a1c0b-4d2e-4a11-9f8e-2b6c5d4e3f21)\n' +
            'with Bearer v1.0-abcdefabcdef and ?api_key=supersecretvalue for ops@example.com',
        },
        { status: 401 },
      ),
    );

    const entitlement = await accountApi('account-1', 'user-token', request).readWorkspaceContainersEntitlement();

    expect(entitlement).toEqual({
      status: 'undetermined',
      reason: expect.stringContaining('status=401'),
    });
    const reason = entitlement.status === 'undetermined' ? entitlement.reason : '';
    for (const secret of [
      '023e105f4ecef8ad9ca31a8372d0c353',
      '7f3a1c0b-4d2e-4a11-9f8e-2b6c5d4e3f21',
      'v1.0-abcdefabcdef',
      'supersecretvalue',
      'ops@example.com',
    ]) {
      expect(reason).not.toContain(secret);
    }
    expect(reason).not.toContain('\n');
  });

  test('leaves the Containers entitlement undetermined when Cloudflare cannot be reached', async () => {
    const request = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('The connection was reset.'));

    await expect(accountApi('account-1', 'user-token', request).readWorkspaceContainersEntitlement()).resolves.toEqual({
      status: 'undetermined',
      reason: 'Cloudflare did not answer the Containers capability check: The connection was reset.',
    });
  });

  test('leaves the Containers entitlement undetermined when the account response is unreadable', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ success: true, result: {} }));

    await expect(accountApi('account-1', 'user-token', request).readWorkspaceContainersEntitlement()).resolves.toEqual({
      status: 'undetermined',
      reason: 'Cloudflare returned an unreadable Containers account response. status=200 codes=none wording=none',
    });
  });

  test('fails closed instead of following a redirected Cloudflare API response', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, {
        status: 307,
        headers: { location: 'https://attacker.example/collect' },
      }),
    );

    await expect(accountApi('account-1', 'user-token', request).getWorkersSubdomain()).rejects.toThrow(
      'Cloudflare API request redirected unexpectedly.',
    );
    expect(request).toHaveBeenCalledWith(
      'https://api.cloudflare.com/client/v4/accounts/account-1/workers/subdomain',
      expect.objectContaining({ redirect: 'manual' }),
    );
  });

  test('deletes managed Worker, D1, and KV resources idempotently by id/name', async () => {
    const d1Id = '12345678-1234-1234-1234-123456789abc';
    const kvId = '0123456789abcdef0123456789abcdef';
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ success: true, result: {} }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const api = accountApi('account-1', 'token', request);

    await api.deleteManagedWorker('cloudchef-deployment-1');
    await api.deleteD1DatabaseById(d1Id);
    await api.deleteKvNamespaceById(kvId);

    expect(request).toHaveBeenNthCalledWith(
      1,
      'https://api.cloudflare.com/client/v4/accounts/account-1/workers/scripts/cloudchef-deployment-1?force=true',
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(request).toHaveBeenNthCalledWith(
      2,
      `https://api.cloudflare.com/client/v4/accounts/account-1/d1/database/${d1Id}`,
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(request).toHaveBeenNthCalledWith(
      3,
      `https://api.cloudflare.com/client/v4/accounts/account-1/storage/kv/namespaces/${kvId}`,
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  test('empties R2 in bounded batches before deleting the bucket', async () => {
    const bucket = 'cloudchef-deployment-1-storage';
    const present = () => Response.json({ success: true, result: { name: bucket } });
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(present())
      .mockResolvedValueOnce(Response.json({ success: true, result: {} }))
      .mockResolvedValueOnce(Response.json({ success: true, result: {} }))
      .mockResolvedValueOnce(
        Response.json({ success: true, result: [{ key: '../retained.txt' }, { key: 'folder/a file?.txt' }] }),
      )
      .mockResolvedValueOnce(Response.json({ success: true, result: { key: 'folder/a file?.txt' } }))
      .mockResolvedValueOnce(present())
      .mockResolvedValueOnce(Response.json({ success: true, result: {} }))
      .mockResolvedValueOnce(Response.json({ success: true, result: {} }))
      .mockResolvedValueOnce(Response.json({ success: true, result: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const api = accountApi('account-1', 'token', request);

    await expect(api.deleteR2Bucket(bucket)).resolves.toBe(false);
    await expect(api.deleteR2Bucket(bucket)).resolves.toBe(true);

    expect(request).toHaveBeenNthCalledWith(
      5,
      `https://api.cloudflare.com/client/v4/accounts/account-1/r2/buckets/${bucket}/objects/folder/a%20file%3F.txt`,
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(request).not.toHaveBeenCalledWith(expect.stringContaining('/objects/%2E%2E/'), expect.anything());
    expect(request).toHaveBeenNthCalledWith(
      3,
      `https://api.cloudflare.com/client/v4/accounts/account-1/r2/buckets/${bucket}/lifecycle`,
      expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('cloudchef-project-deletion'),
      }),
    );
    expect(request).toHaveBeenLastCalledWith(
      `https://api.cloudflare.com/client/v4/accounts/account-1/r2/buckets/${bucket}`,
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  test('does not leak the connected token through provider errors', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ success: false, errors: [{ message: 'permission denied' }] }, { status: 403 }),
      );
    await expect(accountApi('account-1', 'secret-token', request).getWorkersSubdomain()).rejects.toThrow(
      'permission denied',
    );
  });

  test('forces one credential refresh and retries exactly once on a Cloudflare 401', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ success: false }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ success: true, result: { subdomain: 'fresh-subdomain' } }));
    const refreshAccessToken = vi.fn(async () => 'fresh-token');
    const api = accountApi('account-1', 'expired-token', request, refreshAccessToken);

    await expect(api.getWorkersSubdomain()).resolves.toBe('fresh-subdomain');
    expect(refreshAccessToken).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: 'Bearer expired-token' });
    expect(request.mock.calls[1]?.[1]?.headers).toMatchObject({ authorization: 'Bearer fresh-token' });
  });

  test('does not loop when Cloudflare rejects the forced-refresh retry', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ success: false }, { status: 401 }));
    const refreshAccessToken = vi.fn(async () => 'fresh-token');
    const api = accountApi('account-1', 'expired-token', request, refreshAccessToken);

    await expect(api.getWorkersSubdomain()).rejects.toThrow('Cloudflare API request failed (401)');
    expect(refreshAccessToken).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledTimes(2);
  });

  test('reads back the exact public subdomain state', async () => {
    const subdomain = { enabled: true, previews_enabled: false };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ success: true, result: subdomain }))
      .mockResolvedValueOnce(Response.json({ success: true, result: subdomain }));
    const api = accountApi('account-1', 'token', request);

    await expect(api.enableWorkerSubdomain('cloudchef-app')).resolves.toBeUndefined();
    expect(request.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET']);
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({ enabled: true, previews_enabled: false });
  });

  test('refuses a Worker that still serves its versions at preview URLs', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ success: true, result: { enabled: true, previews_enabled: false } }))
      .mockResolvedValueOnce(Response.json({ success: true, result: { enabled: true, previews_enabled: true } }));

    await expect(accountApi('account-1', 'token', request).enableWorkerSubdomain('cloudchef-app')).rejects.toThrow(
      'invalid managed Worker subdomain state',
    );
  });

  describe('workspace container applications', () => {
    const NAMESPACE = '0123456789abcdef0123456789abcdef';
    const APPLICATIONS = 'https://api.cloudflare.com/client/v4/accounts/user-account/containers/applications';
    const ensure = (request: typeof fetch) =>
      accountApi('user-account', 'user-token', request).ensureWorkspaceRuntimeContainer({
        applicationName: 'cloudchef-workspace-user',
        namespaceId: NAMESPACE,
      });
    const created = (overrides: { scheduling_policy?: string; durable_objects?: { namespace_id: string } } = {}) =>
      Response.json({
        id: NAMESPACE,
        name: 'cloudchef-workspace-user',
        scheduling_policy: 'durable_object',
        durable_objects: { namespace_id: NAMESPACE },
        ...overrides,
      });

    test('creates one on the durable_object policy, naming no image, instance type or instance limit', async () => {
      const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(created());

      await expect(ensure(request)).resolves.toBeUndefined();

      expect(request).toHaveBeenNthCalledWith(1, APPLICATIONS, expect.objectContaining({ method: 'GET' }));
      expect(request).toHaveBeenNthCalledWith(2, APPLICATIONS, expect.objectContaining({ method: 'POST' }));
      expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toEqual({
        name: 'cloudchef-workspace-user',
        scheduling_policy: 'durable_object',
        durable_objects: { namespace_id: NAMESPACE },
        observability: { logs: { enabled: true } },
      });
    });

    test('leaves one already on the durable_object policy as it is', async () => {
      const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
        Response.json([
          {
            id: NAMESPACE,
            name: 'cloudchef-workspace-user',
            scheduling_policy: 'durable_object',
            durable_objects: { namespace_id: NAMESPACE },
          },
        ]),
      );

      await ensure(request);

      expect(request).toHaveBeenCalledOnce();
    });

    test('deletes a platform-scheduled one and creates it again for the same namespace', async () => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json([
            {
              id: 'container-application-1',
              name: 'cloudchef-workspace-user',
              scheduling_policy: 'default',
              durable_objects: { namespace_id: NAMESPACE },
            },
          ]),
        )
        .mockResolvedValueOnce(Response.json({ success: true, result: null }))
        .mockResolvedValueOnce(created());
      vi.spyOn(console, 'info').mockImplementation(() => undefined);

      await ensure(request);

      expect(request.mock.calls.map(([url, init]) => [init?.method, String(url)])).toEqual([
        ['GET', APPLICATIONS],
        ['DELETE', `${APPLICATIONS}/container-application-1`],
        ['POST', APPLICATIONS],
      ]);
      expect(JSON.parse(String(request.mock.calls[2]?.[1]?.body))).toMatchObject({
        scheduling_policy: 'durable_object',
        durable_objects: { namespace_id: NAMESPACE },
      });
    });

    test('replaces one created before applications reported their policy', async () => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json([
            {
              id: 'container-application-1',
              name: 'cloudchef-workspace-user',
              durable_objects: { namespace_id: NAMESPACE },
            },
          ]),
        )
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(created());
      vi.spyOn(console, 'info').mockImplementation(() => undefined);

      await ensure(request);

      expect(request.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'DELETE', 'POST']);
    });

    test('never replaces an application of the same name serving another namespace', async () => {
      const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
        Response.json([
          {
            id: 'container-application-1',
            name: 'cloudchef-workspace-user',
            scheduling_policy: 'default',
            durable_objects: { namespace_id: 'f'.repeat(32) },
          },
        ]),
      );

      await expect(ensure(request)).rejects.toThrow('attached to a different Durable Object namespace');
      expect(request).toHaveBeenCalledOnce();
    });

    test('refuses an application Cloudflare created on another policy or namespace', async () => {
      for (const readback of [
        created({ scheduling_policy: 'default' }),
        created({ durable_objects: { namespace_id: 'f'.repeat(32) } }),
      ]) {
        const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(readback);
        await expect(ensure(request)).rejects.toThrow('invalid workspace container application');
      }
    });

    test('preserves Cloudflare Containers error details', async () => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json([]))
        .mockResolvedValueOnce(
          Response.json(
            { success: false, errors: [{ code: 1000, message: 'scheduling_policy is not allowed' }] },
            { status: 400 },
          ),
        );

      await expect(ensure(request)).rejects.toThrow('scheduling_policy is not allowed');
    });

    test('rejects a matching container application without provider identity', async () => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json([{ name: 'cloudchef-workspace-user' }]));

      await expect(ensure(request)).rejects.toThrow('invalid workspace container application');
      expect(request).toHaveBeenCalledOnce();
    });

    describe('deleting an account runtime', () => {
      const BUILDER_NAMESPACE = 'fedcba9876543210fedcba9876543210';
      const ACCOUNT = 'https://api.cloudflare.com/client/v4/accounts/user-account';
      const application = (name: string, id: string) => ({
        id,
        name,
        scheduling_policy: 'durable_object',
        durable_objects: { namespace_id: id },
      });
      const remove = (request: typeof fetch) =>
        accountApi('user-account', 'user-token', request).deleteAccountRuntime('cloudchef-account-user');
      const calls = (request: ReturnType<typeof vi.fn<typeof fetch>>) =>
        request.mock.calls.map(([url, init]) => [init?.method, String(url)]);

      test('deletes the project builder application, then the Worker', async () => {
        const request = vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(
            Response.json([
              application('cloudchef-account-user-builder', BUILDER_NAMESPACE),
              application('cloudchef-account-other-builder', 'a'.repeat(32)),
            ]),
          )
          .mockResolvedValueOnce(new Response(null, { status: 204 }))
          .mockResolvedValueOnce(new Response(null, { status: 204 }));

        await expect(remove(request)).resolves.toBeUndefined();

        expect(calls(request)).toEqual([
          ['GET', APPLICATIONS],
          ['DELETE', `${APPLICATIONS}/${BUILDER_NAMESPACE}`],
          ['DELETE', `${ACCOUNT}/workers/scripts/cloudchef-account-user?force=true`],
        ]);
      });

      test('counts a builder application that is not there, or already gone, as deleted', async () => {
        for (const listing of [[], [application('cloudchef-account-user-builder', BUILDER_NAMESPACE)]]) {
          const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(listing));
          if (listing.length > 0) {
            request.mockResolvedValueOnce(new Response(null, { status: 404 }));
          }
          request.mockResolvedValueOnce(new Response(null, { status: 404 }));

          await expect(remove(request)).resolves.toBeUndefined();

          expect(calls(request).map(([method]) => method)).toEqual(
            listing.length > 0 ? ['GET', 'DELETE', 'DELETE'] : ['GET', 'DELETE'],
          );
        }
      });

      test('stops with Cloudflare’s error when the builder application cannot be deleted', async () => {
        const request = vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(Response.json([application('cloudchef-account-user-builder', BUILDER_NAMESPACE)]))
          .mockResolvedValueOnce(
            Response.json(
              { success: false, errors: [{ code: 1000, message: 'application is busy' }] },
              { status: 409 },
            ),
          );

        await expect(remove(request)).rejects.toThrow(CloudflareAccountApiError);
        expect(calls(request)).toEqual([
          ['GET', APPLICATIONS],
          ['DELETE', `${APPLICATIONS}/${BUILDER_NAMESPACE}`],
        ]);
      });
    });
  });
});
