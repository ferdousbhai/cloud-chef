import { controlPlaneDatabase, envWith } from '~/test/control-plane-d1';
import { describe, expect, it, vi } from 'vitest';
import { createAuthSession, getAuthSession, setSessionContext } from './auth';

describe('Auth sessions', () => {
  it('stores only a hash of the opaque cookie and uses secure production cookie attributes', async () => {
    const captured: unknown[] = [];
    const env = {
      DB: {
        prepare: vi.fn(() => ({
          bind: (...values: unknown[]) => ({
            run: async () => {
              captured.push(...values);
              return { success: true };
            },
          }),
        })),
      },
    } as unknown as Env;

    const { cookie } = await createAuthSession(env, 'user-1', new Request('https://ghostbuild.dev/auth/google/return'));
    const token = cookie.match(/^__Host-gb_session=([^;]+)/)?.[1];
    expect(token).toBeTruthy();
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).not.toContain('Domain=');
    expect(captured[1]).toBe('user-1');
    expect(captured[2]).toMatch(/^[0-9a-f]{64}$/);
    expect(captured[2]).not.toBe(token);
  });

  it('offers each space the person may build in and remembers the selected space until paused', async () => {
    const { database, db } = controlPlaneDatabase();
    database.exec(`
      INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
        VALUES ('user-1', 'Person', 'person@example.com', 1, 1, 1);
    `);
    const env = envWith({ DB: db });
    const cookie = (await createAuthSession(env, 'user-1', new Request('https://cloudchef.build/'))).cookie.split(
      ';',
    )[0];
    const request = () => new Request('https://cloudchef.build/', { headers: { cookie } });

    // Without a configured platform hosting backend or existing spaces, context is null.
    await expect(getAuthSession(env, request())).resolves.toMatchObject({ context: null, contexts: [] });

    database.exec(`
      INSERT INTO organizations (id, name, personal_user_id, created_at, updated_at)
        VALUES ('org-personal', 'Person''s space', 'user-1', 1, 1);
      INSERT INTO organization_members (org_id, user_id, role, joined_at)
        VALUES ('org-personal', 'user-1', 'admin', 1);
      INSERT INTO cloudflare_connections (id, org_id, account_id, account_name, status, created_at, updated_at)
        VALUES ('personal', 'org-personal', 'account-1', 'Mine', 'active', 1, 1);
      INSERT INTO organizations (id, name, created_at, updated_at) VALUES ('org-1', 'Acme', 1, 1);
      INSERT INTO organization_members (org_id, user_id, role, joined_at) VALUES ('org-1', 'user-1', 'member', 1);
      INSERT INTO cloudflare_connections (id, org_id, account_id, account_name, status, created_at, updated_at)
        VALUES ('acme', 'org-1', 'account-2', 'Acme', 'active', 1, 1);
    `);
    const both = await getAuthSession(env, request());
    expect(both?.contexts.map((option) => option.connectionId)).toEqual(['personal', 'acme']);
    expect(both?.context?.connectionId).toBe('personal');

    // A chosen space sticks until the person is paused there.
    await expect(setSessionContext(env, request(), 'acme')).resolves.toBe(true);
    await expect(getAuthSession(env, request())).resolves.toMatchObject({
      context: { orgName: 'Acme', role: 'member', solo: true, personal: false },
    });
    database.exec(`UPDATE organization_members SET paused_at = 2 WHERE org_id = 'org-1'`);
    const paused = await getAuthSession(env, request());
    expect(paused?.context?.connectionId).toBe('personal');
    await expect(setSessionContext(env, request(), 'acme')).resolves.toBe(false);
  });

  it('auto-provisions a managed personal space for invited users and skips uninvited users', async () => {
    const { database, db } = controlPlaneDatabase();
    database.exec(`
      INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES
        ('user-1', 'Ada', 'ada@example.com', 1, 1, 1),
        ('user-2', 'Guest', 'guest@example.com', 1, 1, 1);
      INSERT INTO hosting_invites (email, note, created_at)
        VALUES ('ada@example.com', 'Friend', 1);
      INSERT INTO platform_hosting_backends (id, provider, account_id, host_connection_id, is_default, created_at, updated_at)
        VALUES ('cloudflare-default', 'cloudflare', 'platform-acct', NULL, 1, 1, 1);
    `);
    const env = envWith({ DB: db });
    const cookie = (await createAuthSession(env, 'user-1', new Request('https://cloudchef.build/'))).cookie.split(
      ';',
    )[0];
    const session = await getAuthSession(env, new Request('https://cloudchef.build/', { headers: { cookie } }));
    expect(session?.context).toMatchObject({
      personal: true,
      role: 'admin',
      solo: true,
    });
    expect(session?.contexts).toHaveLength(1);

    const guestCookie = (await createAuthSession(env, 'user-2', new Request('https://cloudchef.build/'))).cookie.split(
      ';',
    )[0];
    const guestSession = await getAuthSession(
      env,
      new Request('https://cloudchef.build/', { headers: { cookie: guestCookie } }),
    );
    expect(guestSession?.context).toBeNull();
    expect(guestSession?.contexts).toHaveLength(0);
  });
});
