import { useEffect } from 'react';
import * as z from 'zod/mini';
import type { CloudflareAuthSession } from '~/lib/.server/auth';
import { getJson, noContentSchema, postJson } from '~/lib/json-request';
import { createAtom, useAtom } from '~/lib/observable';

type AuthState = {
  data: CloudflareAuthSession | null;
  isPending: boolean;
  /** Set when the session couldn't be checked: not the same as being signed out. */
  error: string | null;
};

const workspaceContextSchema = z.object({
  connectionId: z.string(),
  accountName: z.nullable(z.string()),
  orgId: z.string(),
  orgName: z.string(),
  role: z.enum(['admin', 'member']),
  solo: z.boolean(),
  personal: z.boolean(),
});

/** Typed against the server contract, so a drift in `CloudflareAuthSession` fails to compile here. */
const cloudflareAuthSessionSchema: z.ZodMiniType<CloudflareAuthSession> = z.object({
  session: z.object({
    id: z.string(),
    userId: z.string(),
    expiresAt: z.number(),
    createdAt: z.number(),
  }),
  user: z.object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    image: z.nullable(z.string()),
    username: z.nullable(z.string()),
  }),
  context: z.nullable(workspaceContextSchema),
  contexts: z.array(workspaceContextSchema),
});

const authorizationStartSchema = z.object({ authorizationUrl: z.string() });

const SESSION_CACHE_MS = 30_000;
const sessionStore = createAtom<AuthState>({ data: null, isPending: true, error: null });
let loading: Promise<void> | null = null;
let loadedFetch: typeof fetch | null = null;
let loadedAt = 0;

function setState(next: AuthState) {
  sessionStore.set(next);
}

function readSessionHint(): '0' | '1' | null {
  const value = globalThis.document?.querySelector('meta[name="ghostbuild-session-hint"]')?.getAttribute('content');
  return value === '0' || value === '1' ? value : null;
}

async function loadSession(force = false) {
  if (loading) {
    return loading;
  }
  if (!force && loadedFetch === globalThis.fetch && Date.now() - loadedAt < SESSION_CACHE_MS) {
    return;
  }
  if (!force && readSessionHint() === '0') {
    loadedFetch = globalThis.fetch;
    loadedAt = Date.now();
    setState({ data: null, isPending: false, error: null });
    return;
  }
  const activeFetch = globalThis.fetch;
  loading = getJson('/api/auth/session', z.catch(z.nullable(cloudflareAuthSessionSchema), null))
    .then((session) => {
      loadedFetch = activeFetch;
      loadedAt = Date.now();
      setState({ data: session, isPending: false, error: null });
    })
    .catch(() => setState({ data: sessionStore.get().data, isPending: false, error: "Couldn't check your session." }))
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** Checks the session again, after a failed check. */
export function retrySession() {
  setState({ ...sessionStore.get(), isPending: true, error: null });
  void loadSession(true);
}

/** Loads the session again after a change it reflects, such as setting a username. */
export async function refreshSession() {
  await loading;
  await loadSession(true);
}

export const authClient = {
  useSession() {
    const snapshot = useAtom(sessionStore);
    useEffect(() => {
      void loadSession();
    }, []);
    return snapshot;
  },
};

/** Sign in with Google OAuth. */
export async function signInWithGoogle(
  callbackURL = window.location.href,
  options?: { selectAccount?: boolean },
): Promise<boolean> {
  const { authorizationUrl } = await postJson(
    '/api/auth/google/start',
    options?.selectAccount ? { callbackURL, selectAccount: true } : { callbackURL },
    authorizationStartSchema,
    'Unable to start Google sign-in.',
  );
  window.location.assign(authorizationUrl);
  return true;
}

export async function signOutOfCloudChef(): Promise<void> {
  await postJson('/api/auth/sign-out', {}, noContentSchema, 'Unable to sign out.');
  loadedFetch = null;
  loadedAt = 0;
  setState({ data: null, isPending: false, error: null });
}

export async function switchWorkspace(connectionId: string): Promise<void> {
  await postJson('/api/context', { connectionId }, noContentSchema, 'Unable to switch spaces.');
  await refreshSession();
}

/** Keeps an OAuth/callback return URL strictly on the current origin, unwrapping a safe `continue` target after sign-in errors. */
export function createSameOriginReturnURL(target: string, origin = window.location.origin): string {
  try {
    const parsed = new URL(target, origin);
    if (parsed.origin !== origin || parsed.pathname.startsWith('//')) {
      return `${origin}/`;
    }
    const continuation = parsed.searchParams.get('continue');
    if (continuation !== null) {
      if (continuation.startsWith('/') && !continuation.startsWith('//') && !continuation.includes('\\')) {
        const continued = new URL(continuation, origin);
        if (continued.origin === origin) {
          return continued.toString();
        }
      }
      parsed.searchParams.delete('continue');
      parsed.searchParams.delete('google_sign_in');
    }
    return parsed.toString();
  } catch {
    return `${origin}/`;
  }
}
