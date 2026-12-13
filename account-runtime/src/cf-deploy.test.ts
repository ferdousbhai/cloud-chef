import { describe, expect, it } from 'vitest';
import {
  cfBuiltWorker,
  cfPublishArgs,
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
          KV: { type: 'kv_namespace', name: 'cache' },
          FILES: { type: 'r2_bucket', name: 'uploads' },
          JOBS: { type: 'queue', name: 'emails' },
          FLOW: { type: 'workflow', name: 'orders' },
          ALREADY: { type: 'r2_bucket', name: 'p-eb65242892ce-media' },
        },
      },
      projectId,
      new Set(['LEGACY_DB']),
    );
    expect(scoped.env).toEqual({
      DB: { type: 'd1', name: 'p-eb65242892ce-shop-db' },
      LEGACY_DB: { type: 'd1', name: 'old-db' },
      KV: { type: 'kv_namespace', name: 'p-eb65242892ce-cache' },
      FILES: { type: 'r2_bucket', name: 'p-eb65242892ce-uploads' },
      JOBS: { type: 'queue', name: 'p-eb65242892ce-emails' },
      FLOW: { type: 'workflow', name: 'p-eb65242892ce-orders' },
      ALREADY: { type: 'r2_bucket', name: 'p-eb65242892ce-media' },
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
    expect(staticCmd).toContain('--exclude=.git');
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
    expect(serverCmd).toContain('esbuild');
    expect(serverCmd).toContain('src/server.ts');
    expect(serverCmd).toContain('echo "sealed=server migrations=$migrations"');
  });
});
