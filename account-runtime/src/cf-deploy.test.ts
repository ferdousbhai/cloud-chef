import { describe, expect, it } from 'vitest';
import { cfBuiltWorker, cfPublishArgs } from './cf-deploy';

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
});
