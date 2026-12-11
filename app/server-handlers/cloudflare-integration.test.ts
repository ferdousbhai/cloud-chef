import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudflareOAuthOrchestrator } from '~/lib/.server/cloudflare/cloudflare-oauth-orchestrator';
import { cloudflareConnectMessageText } from '~/lib/cloudflare/authorization-recovery';
import { CORE_CLOUDFLARE_OAUTH_SCOPES } from '~/lib/.server/cloudflare/cloudflare-oauth-scope-manifest';

/** Shaped like a real Cloudflare account id; a registry namespace is derived from it. */
const ACCOUNT_ID = '0af9e0921b880657d84a6c07307f8aef';

const mocks = vi.hoisted(() => ({
  CloudflareConnectionChangedError: class CloudflareConnectionChangedError extends Error {},
  getAuthSession: vi.fn(),
  createAuthSession: vi.fn(),
  upsertCloudflareUser: vi.fn(),
  findConnection: vi.fn(),
  // The space made for the person connecting, as the database holds it: none until a test or a connection makes one.
  space: { personal: null as string | null },
  requireActiveConnection: vi.fn(),
  activateConnection: vi.fn(),
  vault: {
    storeOAuthCredential: vi.fn(),
    deleteIfUnreferenced: vi.fn(),
  },
}));

vi.mock('~/lib/.server/auth', () => ({
  getAuthSession: mocks.getAuthSession,
  createAuthSession: mocks.createAuthSession,
  upsertCloudflareUser: mocks.upsertCloudflareUser,
}));
vi.mock('~/lib/.server/cloudflare/cloudflare-connection-repository', () => ({
  findCloudflareConnectionForOrganization: mocks.findConnection,
  // The person's own workspace in the space made for them: bound to no connection, as it always was.
  workspaceBindingConnectionId: () => null,
  findActiveCloudflareConnection: mocks.findConnection,
  requireActiveCloudflareConnection: mocks.requireActiveConnection,
  activateCloudflareConnection: mocks.activateConnection,
  CloudflareConnectionChangedError: mocks.CloudflareConnectionChangedError,
  // Whether the account's authorization may be replaced is the shared-account tests' question (cloudflare-reconnect).
  runsEveryOtherSpaceInAccount: async () => true,
  findCloudflareAuthorization: async () => null,
  deleteUnusedCloudflareAuthorization: () => ({ run: async () => undefined }),
}));
vi.mock('~/lib/.server/cloudflare/cloudflare-credential-vault', () => ({
  D1CloudflareCredentialVault: class {
    static fromEnv() {
      return mocks.vault;
    }
  },
}));
import {
  cloudflareConnectionStatusAction,
  completeCloudflareConnectionAction,
  startCloudflareConnectionAction,
} from './cloudflare-integration';

/**
 * Where a return from Cloudflare that could not finish sends the browser: Settings, saying why. The
 * answer is the message Settings shows for the code in the URL.
 */
function returnFailure(response: Response): string | null {
  expect(response.status).toBe(303);
  const location = new URL(response.headers.get('location') ?? '');
  expect(location.pathname).toBe('/settings');
  expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
  const code = location.searchParams.get('cloudflare_message');
  expect(code).toMatch(/^[a-z_]+$/);
  return code === null ? null : cloudflareConnectMessageText(code);
}

describe('Cloudflare-only authentication', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createAuthSession.mockResolvedValue({
      id: 'session-1',
      cookie: 'cloudchef_session=opaque; HttpOnly; Secure',
    });
    mocks.upsertCloudflareUser.mockResolvedValue({
      id: 'user-1',
      name: 'Person',
      email: 'person@example.com',
      image: null,
    });
    mocks.findConnection.mockResolvedValue(null);
    // Nobody has a space yet unless a test says otherwise.
    mocks.space.personal = null;
    // Signed out unless a test says otherwise.
    mocks.getAuthSession.mockResolvedValue(null);
    mocks.requireActiveConnection.mockResolvedValue(activeConnection());
    mocks.vault.storeOAuthCredential.mockResolvedValue('credential-1');
    mocks.vault.deleteIfUnreferenced.mockResolvedValue(true);
    mocks.activateConnection.mockResolvedValue({
      id: 'connection-1',
      userId: 'user-1',
      accountId: ACCOUNT_ID,
      accountName: 'User Cloudflare',
      status: 'active',
      credentialHandle: 'credential-1',
      grantedOAuthScopes: ['workers-scripts.write', 'd1.write'],
      connectedAt: 100,
      updatedAt: 100,
      generation: 1,
    });
  });

  it('requires Cloudflare authentication for connection status', async () => {
    mocks.getAuthSession.mockResolvedValue(null);
    const response = await cloudflareConnectionStatusAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection'),
      env: { DB: {} } as Env,
    });
    expect(response.status).toBe(401);
  });

  it('returns only connection metadata needed by settings and the isolated-staging guard', async () => {
    mocks.getAuthSession.mockResolvedValue(signedInSession);
    mocks.findConnection.mockResolvedValue(activeConnection());

    const response = await cloudflareConnectionStatusAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection'),
      env: runtimeEnv(),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      accountId: ACCOUNT_ID,
      accountName: 'User Cloudflare',
    });
  });

  it('starts OAuth before any local session exists and keeps only a same-origin return path', async () => {
    const database = oauthDatabase();
    const orchestrator = fakeOrchestrator();
    const response = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://cloudchef.build',
          'CF-Connecting-IP': '192.0.2.10',
        },
        body: JSON.stringify({ callbackURL: 'https://cloudchef.build/create/example?tab=code' }),
      }),
      env: database.env,
      orchestrator,
    });
    expect(response.status).toBe(201);
    expect(response.headers.get('set-cookie')).toContain('cloudchef_oauth_state=');
    expect(response.headers.get('set-cookie')).toContain('HttpOnly');
    expect(response.headers.get('set-cookie')).toContain('SameSite=Lax');
    expect(database.limit).toHaveBeenCalledWith({ key: '192.0.2.10' });
    expect(database.state?.returnTo).toBe('/create/example?tab=code');
    expect(orchestrator.startConnection).toHaveBeenCalledWith({
      returnUrl: expect.stringContaining('/connect/return?state='),
    });
  });

  it('asks for a recent sign-in before attaching a Cloudflare login to a signed-in account', async () => {
    const database = oauthDatabase();
    const orchestrator = fakeOrchestrator();
    // Signed in by email an hour ago, with no Cloudflare login yet: a borrowed session must not attach one.
    mocks.getAuthSession.mockResolvedValue({
      ...signedInSession,
      session: { ...signedInSession.session, createdAt: Date.now() - 60 * 60_000 },
    });
    const response = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: JSON.stringify({ callbackURL: 'https://cloudchef.build/settings' }),
      }),
      env: database.env,
      orchestrator,
    });
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ code: 'reauthentication_required' });
    expect(orchestrator.startConnection).not.toHaveBeenCalled();
  });

  it('rejects cross-origin OAuth initiation', async () => {
    const orchestrator = fakeOrchestrator();
    const database = oauthDatabase();
    const response = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.example' },
        body: '{}',
      }),
      env: database.env,
      orchestrator,
    });

    expect(response.status).toBe(403);
    expect(database.limit).not.toHaveBeenCalled();
    expect(orchestrator.startConnection).not.toHaveBeenCalled();
  });

  it('rate limits OAuth initiation before parsing the body or starting provider work', async () => {
    const database = oauthDatabase({ rateLimitSuccess: false });
    const orchestrator = fakeOrchestrator();
    const response = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://cloudchef.build',
          'CF-Connecting-IP': '192.0.2.11',
        },
        body: '{not-valid-json',
      }),
      env: database.env,
      orchestrator,
    });

    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('60');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(database.limit).toHaveBeenCalledWith({ key: '192.0.2.11' });
    expect(orchestrator.startConnection).not.toHaveBeenCalled();
    expect(database.state).toBeNull();
  });

  it('rejects an oversized OAuth initiation before parsing or provider work', async () => {
    const orchestrator = fakeOrchestrator();
    const response = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: JSON.stringify({ callbackURL: `https://cloudchef.build/${'a'.repeat(5_000)}` }),
      }),
      env: oauthDatabase().env,
      orchestrator,
    });

    expect(response.status).toBe(413);
    expect(orchestrator.startConnection).not.toHaveBeenCalled();
  });

  it('classifies an invalid OAuth initiation payload as a client request error', async () => {
    const orchestrator = fakeOrchestrator();
    const response = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: JSON.stringify({ callbackURL: 'not-a-url' }),
      }),
      env: oauthDatabase().env,
      orchestrator,
    });

    expect(response.status).toBe(400);
    expect(orchestrator.startConnection).not.toHaveBeenCalled();
  });

  it('rejects a same-origin callback path that would resolve as a scheme-relative redirect', async () => {
    const database = oauthDatabase();
    const response = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: JSON.stringify({ callbackURL: 'https://cloudchef.build//attacker.example/landing' }),
      }),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });

    expect(response.status).toBe(201);
    expect(database.state?.returnTo).toBe('/');
  });

  it('revalidates a persisted return path before constructing the completion redirect', async () => {
    const database = oauthDatabase();
    const start = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: '{}',
      }),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });
    database.state!.returnTo = '//attacker.example/landing';
    const stateCookie = start.headers.get('set-cookie')!.split(';', 1)[0];

    const response = await completeCloudflareConnectionAction({
      request: new Request(`https://cloudchef.build/connect/return?state=${database.state!.id}&code=code-1`, {
        headers: { cookie: stateCookie },
      }),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('https://cloudchef.build/');
  });

  it('starts preparing the account runtime as soon as the connection is saved', async () => {
    const database = oauthDatabase();
    const start = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: '{}',
      }),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });
    const stateCookie = start.headers.get('set-cookie')!.split(';', 1)[0];
    const connection = activeConnection();
    mocks.activateConnection.mockImplementation(async () => {
      mocks.findConnection.mockResolvedValue(connection);
    });
    const provision = vi.fn().mockResolvedValue({ status: 'preparing' });

    const response = await completeCloudflareConnectionAction({
      request: new Request(`https://cloudchef.build/connect/return?state=${database.state!.id}&code=code-1`, {
        headers: { cookie: stateCookie },
      }),
      env: { ...database.env, ACCOUNT_RUNTIME_PROVISIONING: {} as Env['ACCOUNT_RUNTIME_PROVISIONING'] },
      orchestrator: fakeOrchestrator(),
      provisionAccountRuntime: provision,
    });

    expect(response.status).toBe(303);
    expect(provision).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: connection.id,
        connectionGeneration: connection.generation,
      }),
    );
  });

  it('completes OAuth, activates the selected account, and creates the app session', async () => {
    const database = oauthDatabase();
    const start = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: JSON.stringify({ callbackURL: 'https://cloudchef.build/settings' }),
      }),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });
    expect(start.status).toBe(201);
    const state = database.state!.id;
    const stateCookie = start.headers.get('set-cookie')!.split(';', 1)[0];
    const response = await completeCloudflareConnectionAction({
      request: new Request(`https://cloudchef.build/connect/return?state=${state}&code=code-1`, {
        headers: { cookie: stateCookie },
      }),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('https://cloudchef.build/settings');
    expect(response.headers.get('set-cookie')).toContain('cloudchef_session=opaque');
    expect(mocks.upsertCloudflareUser).toHaveBeenCalledWith(
      database.env.DB,
      expect.objectContaining({ subject: 'cf-user-1', email: 'person@example.com' }),
      'User Cloudflare',
    );
    expect(mocks.activateConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: 'space-1',
        accountId: ACCOUNT_ID,
        credentialHandle: 'credential-1',
        expectedGeneration: null,
      }),
    );
    expect(mocks.createAuthSession).toHaveBeenCalledWith(database.env, 'user-1', expect.any(Request));
    expect(database.state?.status).toBe('completed');

    const replay = await completeCloudflareConnectionAction({
      request: new Request(`https://cloudchef.build/connect/return?state=${state}&code=code-1`, {
        headers: { cookie: stateCookie },
      }),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });
    expect(returnFailure(replay)).toBe(
      'That Cloudflare authorization was already finished, or is no longer known. Connect Cloudflare again if you need to.',
    );
  });

  it('turns a provider rejection into a safe, retryable settings redirect', async () => {
    const database = oauthDatabase();
    const orchestrator = fakeOrchestrator();
    const start = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: JSON.stringify({ callbackURL: 'https://cloudchef.build/chat/project?panel=code#preview' }),
      }),
      env: database.env,
      orchestrator,
    });
    const stateCookie = start.headers.get('set-cookie')!.split(';', 1)[0];
    const callback = new URL('https://cloudchef.build/connect/return');
    callback.searchParams.set('state', database.state!.id);
    callback.searchParams.set('error', 'invalid_scope');
    callback.searchParams.set('error_description', '<script>steal()</script>');

    const response = await completeCloudflareConnectionAction({
      request: new Request(callback, { headers: { cookie: stateCookie } }),
      env: database.env,
      orchestrator,
    });

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(
      'https://cloudchef.build/settings?continue=%2Fchat%2Fproject%3Fpanel%3Dcode%23preview&cloudflare_authorization=failed#cloudflare',
    );
    expect(response.headers.get('location')).not.toContain('script');
    expect(response.headers.get('set-cookie')).toContain('cloudchef_oauth_state=');
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(database.state?.status).toBe('error');
    expect(orchestrator.completeConnection).not.toHaveBeenCalled();
    expect(mocks.createAuthSession).not.toHaveBeenCalled();
  });

  it('validates browser state before showing provider-error recovery', async () => {
    const database = oauthDatabase();
    const orchestrator = fakeOrchestrator();
    await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: '{}',
      }),
      env: database.env,
      orchestrator,
    });

    const response = await completeCloudflareConnectionAction({
      request: new Request(`https://cloudchef.build/connect/return?state=${database.state!.id}&error=access_denied`),
      env: database.env,
      orchestrator,
    });

    expect(returnFailure(response)).toBe(
      'That Cloudflare authorization was started in another browser or tab. Connect Cloudflare again from here.',
    );
    expect(database.state?.status).toBe('pending');
    expect(orchestrator.completeConnection).not.toHaveBeenCalled();
  });

  it('rejects an oversized OAuth callback field before provider or persistence work', async () => {
    const database = oauthDatabase();
    const orchestrator = fakeOrchestrator();
    const start = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: '{}',
      }),
      env: database.env,
      orchestrator,
    });
    const stateCookie = start.headers.get('set-cookie')!.split(';', 1)[0];

    const response = await completeCloudflareConnectionAction({
      request: new Request(
        `https://cloudchef.build/connect/return?state=${database.state!.id}&code=${'a'.repeat(4_097)}`,
        { headers: { cookie: stateCookie } },
      ),
      env: database.env,
      orchestrator,
    });

    expect(returnFailure(response)).toBe('That Cloudflare authorization couldn’t be read. Connect Cloudflare again.');
    expect(database.state?.status).toBe('pending');
    expect(orchestrator.completeConnection).not.toHaveBeenCalled();
    expect(mocks.createAuthSession).not.toHaveBeenCalled();
  });

  it('leaves the authorization pending when the session cannot be created, so connecting starts over', async () => {
    const database = oauthDatabase();
    const orchestrator = fakeOrchestrator();
    const start = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: '{}',
      }),
      env: database.env,
      orchestrator,
    });
    const stateCookie = start.headers.get('set-cookie')!.split(';', 1)[0];
    mocks.createAuthSession.mockRejectedValueOnce(new Error('session persistence failed'));

    const response = await completeCloudflareConnectionAction({
      request: new Request(`https://cloudchef.build/connect/return?state=${database.state!.id}&code=code-1`, {
        headers: { cookie: stateCookie },
      }),
      env: database.env,
      orchestrator,
    });

    expect(returnFailure(response)).toBe('Cloudflare couldn’t be connected just now. Try again.');
    expect(database.state?.status).toBe('pending');
    expect(database.state?.authenticatedUserId).toBeNull();
  });

  it('rejects a callback that was not initiated by the same browser', async () => {
    const database = oauthDatabase();
    await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: '{}',
      }),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });
    const state = database.state!.id;

    const response = await completeCloudflareConnectionAction({
      request: new Request(`https://cloudchef.build/connect/return?state=${state}&code=code-1`),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });

    expect(returnFailure(response)).toContain('another browser or tab');
    expect(mocks.createAuthSession).not.toHaveBeenCalled();
  });

  it('fails a competing callback and cleans up only through a reference-aware credential delete', async () => {
    const database = oauthDatabase({ knownCloudflareUser: 'user-1' });
    const start = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: '{}',
      }),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });
    const state = database.state!.id;
    const stateCookie = start.headers.get('set-cookie')!.split(';', 1)[0];
    mocks.space.personal = 'space-1';
    mocks.findConnection
      .mockResolvedValueOnce({ credentialHandle: 'credential-old', generation: 4, status: 'active' })
      .mockResolvedValueOnce({
        id: 'connection-1',
        userId: 'user-1',
        accountId: 'different-account',
        accountName: 'Different account',
        status: 'active',
        credentialHandle: 'credential-winner',
        grantedOAuthScopes: ['workers-scripts.write', 'd1.write'],
        connectedAt: 101,
        updatedAt: 101,
        generation: 5,
      });
    mocks.activateConnection.mockRejectedValueOnce(new mocks.CloudflareConnectionChangedError());

    const response = await completeCloudflareConnectionAction({
      request: new Request(`https://cloudchef.build/connect/return?state=${state}&code=code-1`, {
        headers: { cookie: stateCookie },
      }),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });

    expect(returnFailure(response)).toBe(cloudflareConnectMessageText('changed_meanwhile'));
    expect(mocks.activateConnection).toHaveBeenCalledWith(expect.objectContaining({ expectedGeneration: 4 }));
    expect(mocks.vault.deleteIfUnreferenced).toHaveBeenCalledWith('credential-1');
    expect(mocks.vault.deleteIfUnreferenced).not.toHaveBeenCalledWith('credential-old');
    expect(database.state?.status).toBe('pending');
    expect(mocks.createAuthSession).not.toHaveBeenCalled();
  });

  it('adopts an equivalent concurrent connection winner after a raced user callback', async () => {
    const database = oauthDatabase();
    const start = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: '{}',
      }),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });
    const stateCookie = start.headers.get('set-cookie')!.split(';', 1)[0];
    mocks.upsertCloudflareUser.mockResolvedValueOnce({
      id: 'user-1',
      name: 'Person',
      email: 'person@example.com',
      image: null,
    });
    // A Cloudflare login CloudChef doesn't know yet has no space to look up: the only read is of the winner.
    mocks.findConnection.mockResolvedValueOnce({
      id: 'connection-winner',
      userId: 'user-1',
      accountId: ACCOUNT_ID,
      accountName: 'User Cloudflare',
      status: 'active',
      credentialHandle: 'credential-winner',
      grantedOAuthScopes: ['workers-scripts.write', 'd1.write'],
      connectedAt: 101,
      updatedAt: 101,
      generation: 1,
    });
    mocks.activateConnection.mockRejectedValueOnce(new mocks.CloudflareConnectionChangedError());

    const response = await completeCloudflareConnectionAction({
      request: new Request(`https://cloudchef.build/connect/return?state=${database.state!.id}&code=code-1`, {
        headers: { cookie: stateCookie },
      }),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });

    expect(response.status).toBe(303);
    expect(database.state?.authenticatedUserId).toBe('user-1');
    expect(database.state?.status).toBe('completed');
    expect(mocks.vault.deleteIfUnreferenced).toHaveBeenCalledWith('credential-1');
    expect(mocks.createAuthSession).toHaveBeenCalledOnce();
  });

  it('cleans up a superseded callback credential only after the new handle is active', async () => {
    const database = oauthDatabase({ knownCloudflareUser: 'user-1' });
    const start = await startCloudflareConnectionAction({
      request: new Request('https://cloudchef.build/api/cloudflare/connection/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://cloudchef.build' },
        body: '{}',
      }),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });
    const stateCookie = start.headers.get('set-cookie')!.split(';', 1)[0];
    mocks.space.personal = 'space-1';
    mocks.findConnection.mockResolvedValueOnce({ credentialHandle: 'credential-old', generation: 4, status: 'active' });
    mocks.activateConnection.mockResolvedValueOnce({
      id: 'connection-1',
      userId: 'user-1',
      accountId: ACCOUNT_ID,
      accountName: 'User Cloudflare',
      status: 'active',
      credentialHandle: 'credential-1',
      grantedOAuthScopes: ['workers-scripts.write', 'd1.write'],
      connectedAt: 100,
      updatedAt: 100,
      generation: 5,
    });

    const response = await completeCloudflareConnectionAction({
      request: new Request(`https://cloudchef.build/connect/return?state=${database.state!.id}&code=code-1`, {
        headers: { cookie: stateCookie },
      }),
      env: database.env,
      orchestrator: fakeOrchestrator(),
    });

    expect(response.status).toBe(303);
    expect(mocks.activateConnection.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.vault.deleteIfUnreferenced.mock.invocationCallOrder[0],
    );
    expect(mocks.vault.deleteIfUnreferenced).toHaveBeenCalledWith('credential-old');
    expect(mocks.vault.deleteIfUnreferenced).not.toHaveBeenCalledWith('credential-1');
  });
});

/** The person's membership of the space made for them, as the database answers it. */
const MEMBERSHIP = {
  org_id: 'space-1',
  org_name: 'Person’s space',
  role: 'admin',
  paused_at: null,
  drafts_allowed: 1,
  managed: 0,
};

/** Signed in, building in their own Cloudflare account. */
const signedInSession = {
  session: { id: 'session-1', userId: 'user-1', expiresAt: Date.now() + 60_000, createdAt: Date.now() },
  user: { id: 'user-1' },
  context: {
    connectionId: 'connection-1',
    accountName: 'User Cloudflare',
    orgId: 'space-1',
    orgName: 'Person’s space',
    role: 'admin',
    draftsAllowed: true,
    hosting: 'own',
    solo: true,
    personal: true,
  },
};

function activeConnection(generation = 1, grantedOAuthScopes: string[] = [...CORE_CLOUDFLARE_OAUTH_SCOPES]) {
  return {
    id: 'connection-1',
    orgId: 'space-1',
    personalUserId: 'user-1',
    accountId: ACCOUNT_ID,
    accountName: 'User Cloudflare',
    status: 'active' as const,
    credentialHandle: 'credential-1',
    grantedOAuthScopes,
    connectedAt: 100,
    updatedAt: 100,
    generation,
  };
}

function runtimeEnv(): Env {
  const db = {
    prepare(sql: string) {
      if (sql.includes('FROM organization_members AS members')) {
        return { bind: () => ({ first: async () => MEMBERSHIP }) };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  } as unknown as D1Database;
  return {
    DB: db,
    CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(1))),
  } as unknown as Env;
}

function fakeOrchestrator(): Pick<CloudflareOAuthOrchestrator, 'startConnection' | 'completeConnection'> {
  return {
    startConnection: vi.fn(async () => ({
      sessionId: 'provider-session',
      authorizationUrl: 'https://dash.cloudflare.com/oauth2/auth?client_id=test',
      expiresAt: Date.now() + 60_000,
    })),
    completeConnection: vi.fn(async () => ({
      user: {
        subject: 'cf-user-1',
        email: 'person@example.com',
        name: 'Person',
        picture: null,
      },
      accountId: ACCOUNT_ID,
      accountName: 'User Cloudflare',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      accessTokenExpiresAt: Date.now() + 3_600_000,
      grantedOAuthScopes: ['workers-scripts.write', 'd1.write'],
    })),
  };
}

/** `knownCloudflareUser`: the user whose Cloudflare login the callback comes back with, if CloudChef has one. */
function oauthDatabase(options: { rateLimitSuccess?: boolean; knownCloudflareUser?: string } = {}) {
  type State = {
    id: string;
    providerSessionId: string;
    returnTo: string;
    status: 'pending' | 'completed' | 'expired' | 'error';
    expiresAt: number;
    authenticatedUserId: string | null;
    updatedAt: number;
  };
  let state: State | null = null;
  const limit = vi.fn(async () => ({ success: options.rateLimitSuccess ?? true }));
  const db = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          return {
            first: async () => {
              if (sql.includes('FROM organization_members AS members')) {
                return MEMBERSHIP;
              }
              if (sql.includes('FROM organizations WHERE personal_user_id')) {
                return mocks.space.personal ? { id: mocks.space.personal } : null;
              }
              if (sql.includes('FROM "user" WHERE cloudflare_subject')) {
                return options.knownCloudflareUser ? { id: options.knownCloudflareUser } : null;
              }
              if (!sql.includes('FROM cloudflare_oauth_states') || !state) {
                return null;
              }
              if (state.status !== 'pending' || values[0] !== state.id) {
                return null;
              }
              return {
                provider_session_id: state.providerSessionId,
                return_to: state.returnTo,
                expires_at: state.expiresAt,
              };
            },
            // The person connecting is the only one in their space.
            all: async () => ({ results: sql.includes('FROM organization_members') ? [{ user_id: 'user-1' }] : [] }),
            run: async () => {
              if (sql.includes('INSERT INTO cloudflare_oauth_states')) {
                state = {
                  id: values[0] as string,
                  providerSessionId: values[1] as string,
                  returnTo: values[2] as string,
                  status: 'pending',
                  expiresAt: values[3] as number,
                  authenticatedUserId: null,
                  updatedAt: values[5] as number,
                };
              } else if (sql.includes("status = 'expired'") && state) {
                state = { ...state, status: 'expired', updatedAt: values[0] as number };
              } else if (sql.includes('SET status = ?, authenticated_user_id = ?') && state) {
                const [status, userId, updatedAt, id] = values;
                if (state.status !== 'pending' || id !== state.id) {
                  return { success: true, meta: { changes: 0 } };
                }
                state = {
                  ...state,
                  // SAFETY: the settle binds its status, user, and time first, in that order.
                  status: status as State['status'],
                  authenticatedUserId: userId as string | null,
                  updatedAt: updatedAt as number,
                };
              }
              return { success: true, meta: { changes: 1 } };
            },
          };
        },
      };
    },
    // The only batch here makes the space of someone who had none.
    batch: async (statements: readonly object[]) => {
      mocks.space.personal = 'space-1';
      return statements.map(() => ({ success: true, meta: { changes: 1 } }));
    },
  } as unknown as D1Database;
  return {
    env: {
      DB: db,
      CLOUDFLARE_OAUTH_START_RATE_LIMITER: { limit },
      CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(1))),
    } as unknown as Env,
    get state() {
      return state;
    },
    limit,
  };
}
