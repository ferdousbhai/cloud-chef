import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchAccountRuntime } from './runtime-fetch';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('fetchAccountRuntime', () => {
  it('routes shared platform runtime requests over HTTPS fetch so runtime callbacks to ghostbuild.dev succeed', async () => {
    const globalFetch = vi.fn(async (input: URL | RequestInfo) =>
      Response.json({ via: 'http', url: input instanceof URL ? input.href : String(input) }),
    );
    vi.stubGlobal('fetch', globalFetch);

    const init: RequestInit = { headers: { authorization: 'Bearer cap-token', origin: 'https://ghostbuild.dev' } };
    const response = await fetchAccountRuntime(
      {
        endpoint: 'https://cloudchef-account-5d0a747e955a0d42.ferdousbd.workers.dev',
        token: 'cap-token',
      },
      '/v1/projects/branches?project=123',
      init,
    );

    expect(globalFetch).toHaveBeenCalledTimes(1);
    expect(globalFetch).toHaveBeenCalledWith(
      new URL('https://cloudchef-account-5d0a747e955a0d42.ferdousbd.workers.dev/v1/projects/branches?project=123'),
      init,
    );
    expect(await response.json()).toEqual({
      via: 'http',
      url: 'https://cloudchef-account-5d0a747e955a0d42.ferdousbd.workers.dev/v1/projects/branches?project=123',
    });
  });

  it('passes absolute URL targets straight through to global fetch', async () => {
    const globalFetch = vi.fn(async () => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', globalFetch);

    const target = new URL(
      'https://cloudchef-account-external.other.workers.dev/v1/git/abc/info/refs?service=git-upload-pack',
    );
    const response = await fetchAccountRuntime(
      {
        endpoint: 'https://cloudchef-account-external.other.workers.dev',
        token: 'cap-token',
      },
      target,
      { method: 'GET', redirect: 'manual' },
    );

    expect(globalFetch).toHaveBeenCalledTimes(1);
    expect(globalFetch).toHaveBeenCalledWith(target, { method: 'GET', redirect: 'manual' });
    expect(await response.text()).toBe('ok');
  });
});
