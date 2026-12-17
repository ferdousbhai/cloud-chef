import { describe, expect, it } from 'vitest';
import {
  cfBuiltWorker,
  cfPublishArgs,
  ensureManagedCustomDomain,
  managedAppHostname,
  publishedAddress,
  scopeConfigResourcesForProject,
  sealServerAppCommand,
  sealStaticAssetsCommand,
} from './cf-deploy';

describe('cf deploy helpers', () => {
  it('enables auto-provisioning for unrestricted production deploys and keeps it off for restricted ones', () => {
    expect(cfPublishArgs('production', 'main', true)).toBe('deploy --prebuilt --provision=true');
    expect(cfPublishArgs('production', 'main', false)).toBe('deploy --prebuilt --provision=false');
    expect(cfPublishArgs('production', 'main')).toBe('deploy --prebuilt --provision=false');
    expect(cfPublishArgs('preview', 'feat-1', true)).toBe(
      "workers versions create --prebuilt --preview-alias 'feat-1'",
    );
  });

  it('queues migrations for a single explicit-id D1 database and for an auto-provisioned D1 database', () => {
    const withId = cfBuiltWorker(
      `${JSON.stringify({
        name: 'my-app',
        env: { DB: { type: 'd1', name: 'my-db', id: '11111111-1111-4111-8111-111111111111' } },
      })}\nmigrations=yes version=v1`,
    );
    expect(withId).toMatchObject({
      workerName: 'my-app',
      migrations: [{ binding: 'DB', databaseName: 'my-db', databaseId: '11111111-1111-4111-8111-111111111111' }],
      notes: [],
    });

    const autoProvisioned = cfBuiltWorker(
      `${JSON.stringify({
        name: 'my-app',
        env: { DB: { type: 'd1', name: 'my-db' } },
      })}\nmigrations=yes version=v1`,
    );
    expect(autoProvisioned).toMatchObject({
      workerName: 'my-app',
      migrations: [{ binding: 'DB', databaseName: 'my-db' }],
      notes: [],
    });

    const unnamedAutoProvisioned = cfBuiltWorker(
      `${JSON.stringify({
        name: 'my-app',
        env: { DB: { type: 'd1' } },
      })}\nmigrations=yes version=v1`,
    );
    expect(unnamedAutoProvisioned).toMatchObject({
      workerName: 'my-app',
      migrations: [{ binding: 'DB', databaseName: '' }],
      notes: [],
    });
  });

  it('scopes auto-provisioned D1/KV/R2/Queue/Workflow bindings to the project prefix while preserving live grandfathered bindings', () => {
    const projectId = 'eb652428-92ce-498e-8457-37e871c36aea';
    const scoped = scopeConfigResourcesForProject(
      {
        name: 'cc-shop-eb652428',
        env: {
          DB: { type: 'd1', name: 'shop-db' },
          LEGACY_DB: { type: 'd1', name: 'old-db' },
          KV: { type: 'kv', name: 'cache' },
          FILES: { type: 'r2', name: 'uploads' },
          JOBS: { type: 'queue', name: 'emails' },
          FLOW: { type: 'workflow', name: 'orders' },
          ALREADY: { type: 'r2', name: 'p-eb65242892ce-media' },
        },
      },
      projectId,
      new Set(['LEGACY_DB']),
    );
    expect(scoped.env).toEqual({
      DB: { type: 'd1', name: 'p-eb65242892ce-shop-db' },
      LEGACY_DB: { type: 'd1', name: 'old-db' },
      KV: { type: 'kv', name: 'p-eb65242892ce-cache' },
      FILES: { type: 'r2', name: 'p-eb65242892ce-uploads' },
      JOBS: { type: 'queue', name: 'p-eb65242892ce-emails' },
      FLOW: { type: 'workflow', name: 'p-eb65242892ce-orders' },
      ALREADY: { type: 'r2', name: 'p-eb65242892ce-media' },
    });
  });

  it('seals static asset sites and cloudchef.json server apps into valid Build Output v1 commands', () => {
    const staticCmd = sealStaticAssetsCommand({
      outputDir: 'dist',
      workerName: 'cc-demo-eb652428',
      spa: true,
      allowRootFallback: false,
    });
    expect(staticCmd).toContain("candidate='dist'");
    expect(staticCmd).toContain("--exclude='.git'");
    expect(staticCmd).toContain("--exclude='.env'");
    expect(staticCmd).toContain('echo "output=$candidate"');

    const { command: serverCmd, migrations } = sealServerAppCommand({
      entry: 'src/server.ts',
      outputDir: 'dist',
      workerName: 'cc-api-eb652428',
      projectId: 'eb652428-92ce-498e-8457-37e871c36aea',
      spa: false,
      addons: { database: true, storage: true, kv: true },
    });
    expect(migrations).toEqual([{ binding: 'DB', databaseName: 'p-eb65242892ce-db' }]);
    expect(serverCmd).toContain('/opt/cloudchef/esbuild');
    expect(serverCmd).not.toContain('--prefix /opt/cloudchef/cf');
    expect(serverCmd).toContain('src/server.ts');
    expect(serverCmd).toContain('echo "sealed=server migrations=$migrations"');
    const configB64 = serverCmd.match(
      /printf %s '([^']+)' \| base64 -d > '\/opt\/cloudchef\/publish\/\.cloudflare\/output\/v1\/workers\/default\/worker\.config\.json'/,
    )?.[1];
    const parsedConfig = JSON.parse(Buffer.from(configB64 ?? '', 'base64').toString('utf8'));
    expect(parsedConfig.env).toMatchObject({
      DB: { type: 'd1', name: 'p-eb65242892ce-db' },
      STORAGE: { type: 'r2', name: 'p-eb65242892ce-storage' },
      KV: { type: 'kv', name: 'p-eb65242892ce-kv' },
      ASSETS: { type: 'assets' },
    });
  });

  it('computes managed app hostnames and attaches custom domains idempotently on ghostbuild.dev', async () => {
    expect(managedAppHostname('cc-palette-12345678', 'ghostbuild.dev')).toBe('cc-palette-12345678.ghostbuild.dev');
    expect(managedAppHostname('cc-palette-12345678', '  GHOSTBUILD.DEV. ')).toBe('cc-palette-12345678.ghostbuild.dev');
    expect(managedAppHostname('cc-palette-12345678', 'not a domain')).toBeNull();

    // Already attached: skips API calls completely.
    let calls = 0;
    const skipped = await ensureManagedCustomDomain({
      accountId: 'acct-1',
      workerName: 'cc-palette-12345678',
      appBaseDomain: 'ghostbuild.dev',
      token: 'tok',
      existingDomains: ['cc-palette-12345678.ghostbuild.dev'],
      fetchFn: async () => {
        calls += 1;
        return new Response(null, { status: 500 });
      },
    });
    expect(skipped).toEqual({ hostname: 'cc-palette-12345678.ghostbuild.dev', newlyAttached: false });
    expect(calls).toBe(0);

    // Not yet attached: looks up zone and PUTs /workers/domains/records.
    const requested: Array<{ method: string; url: string; body?: string }> = [];
    const attached = await ensureManagedCustomDomain({
      accountId: 'acct-1',
      workerName: 'cc-palette-12345678',
      appBaseDomain: 'ghostbuild.dev',
      token: 'tok',
      existingDomains: [],
      fetchFn: async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        requested.push({
          method: init?.method ?? 'GET',
          url,
          body: init?.body ? String(init.body) : undefined,
        });
        if (url.includes('/zones?')) {
          return Response.json({
            success: true,
            result: [{ id: 'zone-ghost', name: 'ghostbuild.dev', status: 'active' }],
          });
        }
        return Response.json({
          success: true,
          result: { id: 'dom-1', hostname: 'cc-palette-12345678.ghostbuild.dev', service: 'cc-palette-12345678' },
        });
      },
    });
    expect(attached).toEqual({ hostname: 'cc-palette-12345678.ghostbuild.dev', newlyAttached: true });
    expect(requested).toHaveLength(2);
    expect(requested[0]?.url).toContain('/zones?name=ghostbuild.dev');
    expect(requested[1]?.method).toBe('PUT');
    expect(requested[1]?.url).toContain('/accounts/acct-1/workers/domains/records');
    expect(JSON.parse(requested[1]!.body!)).toEqual({
      hostname: 'cc-palette-12345678.ghostbuild.dev',
      zone_id: 'zone-ghost',
      service: 'cc-palette-12345678',
      environment: 'production',
    });
  });

  it('prefers custom domains over managed ghostbuild.dev and managed ghostbuild.dev over workers.dev', () => {
    const baseAnswers = {
      subdomain: { result: { subdomain: 'ferdousbd' } },
      workerSubdomain: { result: { enabled: true } },
    };

    // Managed domain beats workers.dev.
    expect(
      publishedAddress({
        kind: 'production',
        workerName: 'cc-palette-12345678',
        alias: 'main',
        appBaseDomain: 'ghostbuild.dev',
        attachedHostname: 'cc-palette-12345678.ghostbuild.dev',
        answers: { ...baseAnswers, domains: { result: [] } },
      }),
    ).toBe('https://cc-palette-12345678.ghostbuild.dev');

    // User custom domain beats managed ghostbuild.dev.
    expect(
      publishedAddress({
        kind: 'production',
        workerName: 'cc-palette-12345678',
        alias: 'main',
        appBaseDomain: 'ghostbuild.dev',
        attachedHostname: 'cc-palette-12345678.ghostbuild.dev',
        answers: {
          ...baseAnswers,
          domains: {
            result: [
              { hostname: 'cc-palette-12345678.ghostbuild.dev', service: 'cc-palette-12345678' },
              { hostname: 'palettes.example.com', service: 'cc-palette-12345678' },
            ],
          },
        },
      }),
    ).toBe('https://palettes.example.com');

    // Falls back to workers.dev if no custom or managed domain exists.
    expect(
      publishedAddress({
        kind: 'production',
        workerName: 'cc-palette-12345678',
        alias: 'main',
        answers: { ...baseAnswers, domains: { result: [] } },
      }),
    ).toBe('https://cc-palette-12345678.ferdousbd.workers.dev');
  });
});
