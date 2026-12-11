import { useSyncExternalStore } from 'react';
import * as z from 'zod/mini';

/**
 * Browser-only AI connection for Sara / creators using Gemini 4 Neon in CloudChef:
 * - Zero API keys are ever stored in CloudChef D1 or on CloudChef servers.
 * - Supports 1-click OpenRouter OAuth PKCE (exchanged directly from the browser against `openrouter.ai/api/v1/auth/keys`)
 *   and optional direct Google AI Studio keys (`aistudio.google.com/apikey`).
 * - Stored strictly in this browser's `localStorage` and forwarded over HTTPS only for the active edit request.
 */

export type AiProvider = 'openrouter' | 'google';

export type BrowserAiConnection = {
  provider: AiProvider;
  apiKey: string;
  connectedAt: number;
};

const STORAGE_KEY = 'cloudchef:ai-connection';
const PKCE_STORAGE_KEY = 'cloudchef:openrouter-pkce';
const CHANGE_EVENT = 'cloudchef:ai-connection-changed';
const OPENROUTER_AUTH_URL = 'https://openrouter.ai/auth';
const OPENROUTER_KEYS_URL = 'https://openrouter.ai/api/v1/auth/keys';
const CALLBACK_PARAM = 'ai_callback';
const CALLBACK_VALUE = 'openrouter';

const storedConnectionSchema = z.object({
  provider: z.enum(['openrouter', 'google']),
  apiKey: z.string().check(z.minLength(8), z.maxLength(512)),
  connectedAt: z.int().check(z.positive()),
});

const openRouterKeyResponseSchema = z.object({
  key: z.string().check(z.minLength(8), z.maxLength(512)),
});

let cachedRaw: string | null | undefined;
let cachedValue: BrowserAiConnection | null = null;

/** Reads the browser-local AI connection, or null if not connected on this device. */
export function readAiConnection(): BrowserAiConnection | null {
  if (!('window' in globalThis)) {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) {
      return cachedValue;
    }
    cachedRaw = raw;
    if (!raw) {
      cachedValue = null;
      return null;
    }
    const parsed = storedConnectionSchema.safeParse(JSON.parse(raw));
    cachedValue = parsed.success ? parsed.data : null;
    return cachedValue;
  } catch {
    return null;
  }
}

/** Saves a user's AI key strictly in this browser's `localStorage` (never sent to CloudChef for storage). */
export function saveAiConnection(input: { provider: AiProvider; apiKey: string }): BrowserAiConnection {
  const apiKey = input.apiKey.trim();
  const next: BrowserAiConnection = {
    provider: input.provider,
    apiKey,
    connectedAt: Date.now(),
  };
  const serialized = JSON.stringify(next);
  window.localStorage.setItem(STORAGE_KEY, serialized);
  cachedRaw = serialized;
  cachedValue = next;
  window.dispatchEvent(new Event(CHANGE_EVENT));
  return next;
}

/** Removes the AI key from this browser immediately. */
export function clearAiConnection(): void {
  if (!('window' in globalThis)) {
    return;
  }
  window.localStorage.removeItem(STORAGE_KEY);
  cachedRaw = null;
  cachedValue = null;
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(callback: () => void): () => void {
  if (!('window' in globalThis)) {
    return () => undefined;
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === STORAGE_KEY) {
      cachedRaw = undefined;
      callback();
    }
  };
  window.addEventListener(CHANGE_EVENT, callback);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener('storage', onStorage);
  };
}

/** Reactive React hook for the current browser-local AI connection. */
export function useBrowserAiConnection() {
  const connection = useSyncExternalStore(subscribe, readAiConnection, () => null);
  return {
    connection,
    save: saveAiConnection,
    clear: clearAiConnection,
  };
}

/** Masks an API key for display (e.g. `sk-or-…9c96`). */
export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 10) {
    return '••••••••';
  }
  return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`;
}

/** Human-readable provider label for UI chrome. */
export function aiProviderLabel(provider: AiProvider): string {
  return provider === 'openrouter' ? 'OpenRouter (Gemini 4 Neon)' : 'Google AI Studio (Gemini 4 Neon)';
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Generates a cryptographic PKCE verifier and S256 challenge. */
export async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  const verifier = base64Url(random);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = base64Url(new Uint8Array(digest));
  return { verifier, challenge };
}

/**
 * Starts OpenRouter's browser-side OAuth PKCE flow, returning the user right back to `returnUrl` (defaults to the
 * current page) once they approve access.
 */
export async function startOpenRouterPkce(returnUrl?: string): Promise<void> {
  const { verifier, challenge } = await createPkcePair();
  window.sessionStorage.setItem(PKCE_STORAGE_KEY, verifier);
  const callback = new URL(returnUrl ?? window.location.href, window.location.origin);
  callback.searchParams.delete('code');
  callback.searchParams.set(CALLBACK_PARAM, CALLBACK_VALUE);
  const authUrl = new URL(OPENROUTER_AUTH_URL);
  authUrl.searchParams.set('callback_url', callback.toString());
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  window.location.assign(authUrl.toString());
}

export type PkceCallbackResult =
  { status: 'none' } | { status: 'connected'; connection: BrowserAiConnection } | { status: 'error'; message: string };

/**
 * Completes an OpenRouter OAuth PKCE redirect when `?ai_callback=openrouter&code=...` is present in the URL. Strips
 * the code from the URL immediately and exchanges it directly from the browser against OpenRouter so CloudChef's
 * servers never see or store the key during setup.
 */
export async function completeOpenRouterPkceIfPresent(fetchImpl: typeof fetch = fetch): Promise<PkceCallbackResult> {
  if (!('window' in globalThis)) {
    return { status: 'none' };
  }
  const url = new URL(window.location.href);
  if (url.searchParams.get(CALLBACK_PARAM) !== CALLBACK_VALUE) {
    return { status: 'none' };
  }
  const code = url.searchParams.get('code')?.trim() ?? '';
  url.searchParams.delete(CALLBACK_PARAM);
  url.searchParams.delete('code');
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);

  const verifier = window.sessionStorage.getItem(PKCE_STORAGE_KEY);
  window.sessionStorage.removeItem(PKCE_STORAGE_KEY);
  if (!code || !verifier) {
    return { status: 'error', message: 'The OpenRouter sign-in expired. Click Connect with OpenRouter to try again.' };
  }
  try {
    const response = await fetchImpl(OPENROUTER_KEYS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        code_challenge_method: 'S256',
        code_verifier: verifier,
      }),
    });
    if (!response.ok) {
      return { status: 'error', message: 'OpenRouter could not finish connecting. Try again.' };
    }
    const parsed = openRouterKeyResponseSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
      return { status: 'error', message: 'OpenRouter returned an unexpected response. Try again.' };
    }
    const connection = saveAiConnection({ provider: 'openrouter', apiKey: parsed.data.key });
    return { status: 'connected', connection };
  } catch {
    return { status: 'error', message: 'Could not reach OpenRouter to finish connecting. Try again.' };
  }
}
