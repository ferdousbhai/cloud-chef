import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchAccountRuntime, PLATFORM_RUNTIME_WORKER_NAME } from './runtime-fetch';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('fetchAccountRuntime', () => {
  it('routes shared platform runtime requests through the PLATFORM_RUNTIME Service Binding', async () => {
    const bindingFetch = vi.fn(async (req: Request) => Response.json({ via: 'service-binding', url: req.url }));
    const globalFetch = vi.fn(async () => Response.json({ via: 'http' }));
    vi.stubGlobal('fetch', globalFetch);

    const response = await fetchAccountRuntime(
      { PLATFORM_RUNTIME: { fetch: bindingFetch } },
      {
        endpoint: `https://${PLATFORM_RUNTIME_WORKER_NAME}.ferdousbd.workers.dev`,
        token: 'cap-token',
        workerName: PLATFORM_RUNTIME_WORKER_NAME,
      },
      '/v1/projects/tree?project=123',
      { headers: { authorization: 'Bearer cap-token', origin: 'https://ghostbuild.dev' } },
    );

    expect(bindingFetch).toHaveBeenCalledTimes(1);
    expect(globalFetch).not.toHaveBeenCalled();
    expect(await response.json()).toEqual({
      via: 'service-binding',
      url: `https://${PLATFORM_RUNTIME_WORKER_NAME}.ferdousbd.workers.dev/v1/projects/tree?project=123`,
    });
  });

  it('falls back to HTTPS fetch for external runtimes or when the binding is absent', async () => {
    const bindingFetch = vi.fn(async () => Response.json({ via: 'service-binding' }));
    const globalFetch = vi.fn(async () => Response.json({ via: 'http' }));
    vi.stubGlobal('fetch', globalFetch);

    const response = await fetchAccountRuntime(
      { PLATFORM_RUNTIME: { fetch: bindingFetch } },
      {
        endpoint: 'https://cloudchef-account-external.other.workers.dev',
        token: 'cap-token',
        workerName: 'cloudchef-account-external',
      },
      '/v1/projects/tree?project=123',
    );

    expect(bindingFetch).not.toHaveBeenCalled();
    expect(globalFetch).toHaveBeenCalledTimes(1);
    expect(await response.json()).toEqual({ via: 'http' });
  });
});
