// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearAiConnection,
  completeOpenRouterPkceIfPresent,
  createPkcePair,
  maskApiKey,
  readAiConnection,
  saveAiConnection,
} from './ai-connection.client';

afterEach(() => {
  clearAiConnection();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('browser-only AI connection', () => {
  it('saves, masks, reads, and clears keys strictly in localStorage', () => {
    expect(readAiConnection()).toBeNull();
    const saved = saveAiConnection({ provider: 'google', apiKey: 'AIzaSyDemoKey1234567890' });
    expect(saved.provider).toBe('google');
    expect(readAiConnection()).toEqual(saved);
    expect(maskApiKey(saved.apiKey)).toBe('AIzaSy…7890');

    clearAiConnection();
    expect(readAiConnection()).toBeNull();
  });

  it('creates valid S256 PKCE pairs and completes OpenRouter callback directly in the browser', async () => {
    const { verifier, challenge } = await createPkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(40);
    expect(challenge.length).toBeGreaterThanOrEqual(40);
    expect(challenge).not.toBe(verifier);

    window.sessionStorage.setItem('cloudchef:openrouter-pkce', verifier);
    window.history.replaceState(null, '', '/ferdous/sara-site?ai_callback=openrouter&code=auth_code_123');

    const fakeFetch = vi.fn(async () =>
      Response.json({ key: 'sk-or-v1-browser-only-demo-key-9999', user_id: 'user_1' }),
    );
    const result = await completeOpenRouterPkceIfPresent(fakeFetch);

    expect(result.status).toBe('connected');
    expect(window.location.pathname).toBe('/ferdous/sara-site');
    expect(window.location.search).toBe('');
    expect(window.sessionStorage.getItem('cloudchef:openrouter-pkce')).toBeNull();
    expect(readAiConnection()?.provider).toBe('openrouter');
    expect(readAiConnection()?.apiKey).toBe('sk-or-v1-browser-only-demo-key-9999');
    expect(fakeFetch).toHaveBeenCalledWith(
      'https://openrouter.ai/api/v1/auth/keys',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});
