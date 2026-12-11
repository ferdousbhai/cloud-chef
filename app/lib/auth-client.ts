import { createClientOnlyFn } from '@tanstack/react-start';
import { useEffect } from 'react';
import * as z from 'zod/mini';
import type { CloudflareAuthSession } from '~/lib/.server/auth';
import { captureProductEvent } from '~/lib/telemetry.client';
import {
  CLOUDFLARE_AUTHORIZATION_ERROR_PARAM,
  CLOUDFLARE_CONNECT_MESSAGE_PARAM,
} from '~/lib/cloudflare/authorization-recovery';
import { getJson, noContentSchema, postJson, RequestError } from '~/lib/json-request';
import { createAtom, useAtom } from '~/lib/observable';

// Client-only: the telemetry module may not be reached from server code, which imports this file.
const captureCloudflareConnectStarted = createClientOnlyFn(() => {
  void captureProductEvent('cloudflare_connect_started');
});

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
  draftsAllowed: z.boolean(),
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

/** Refused until the person signs in again (Cloudflare, Google or an emailed link): their session is too old. */
export class ReauthenticationRequiredError extends Error {}

const sessionStore = createAtom<AuthState>({ data: null, isPending: true, error: null });
let loading: Promise<void> | null = null;

function setState(next: AuthState) {
  sessionStore.set(next);
}

async function loadSession() {
  if (loading) {
    return loading;
  }
  // An answer that isn't a session is no session: signed out.
  loading = getJson('/api/auth/session', z.catch(z.nullable(cloudflareAuthSessionSchema), null))
    .then((session) => {
      setState({ data: session, isPending: false, error: null });
    })
    // A failed check keeps what was known (nothing, on a first load) and says so, rather than looking signed out.
    .catch(() => setState({ data: sessionStore.get().data, isPending: false, error: "Couldn't check your session." }))
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** Checks the session again, after a failed check. */
export function retrySession() {
  setState({ ...sessionStore.get(), isPending: true, error: null });
  void loadSession();
}

/** Loads the session again after a change it reflects, such as a team's new name in `contexts`. */
export async function refreshSession() {
  // A check already under way may have started before the change, so this one follows it.
  await loading;
  await loadSession();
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

export async function signInWithCloudflare(
  callbackURL = window.location.href,
  options: { organizationId?: string } = {},
): Promise<boolean> {
  captureCloudflareConnectStarted();
  try {
    const { authorizationUrl } = await postJson(
      '/api/cloudflare/connection/start',
      { callbackURL, organizationId: options.organizationId },
      authorizationStartSchema,
      'Unable to start Cloudflare authorization.',
    );
    window.location.assign(authorizationUrl);
    return true;
  } catch (error) {
    throw error instanceof RequestError && error.code === 'reauthentication_required'
      ? new ReauthenticationRequiredError(error.message)
      : error;
  }
}

/** Sign in with Google: for people without a Cloudflare login, such as collaborators on a shared project. */
export async function signInWithGoogle(
  callbackURL = window.location.href,
  options: { separateAccount?: boolean } = {},
): Promise<boolean> {
  const { authorizationUrl } = await postJson(
    '/api/auth/google/start',
    { callbackURL, separateAccount: options.separateAccount },
    authorizationStartSchema,
    'Unable to start Google sign-in.',
  );
  window.location.assign(authorizationUrl);
  return true;
}

/** Emails a one-time sign-in link to `email`; the link returns to `callbackURL`. */
export async function requestEmailSignInLink(email: string, callbackURL = window.location.href) {
  await postJson('/api/auth/email/start', { email, callbackURL }, z.looseObject({}), 'Unable to send a sign-in link.');
}

/** The address an emailed sign-in link is for, without using it up. */
export async function describeEmailSignIn(token: string): Promise<string> {
  const { email } = await postJson(
    '/api/auth/email/describe',
    { token },
    z.object({ email: z.string() }),
    'This sign-in link is not valid.',
  );
  return email;
}

/** Completes a sign-in from an emailed link; returns where to go next. */
export async function completeEmailSignIn(token: string, options: { separateAccount?: boolean } = {}): Promise<string> {
  const { returnTo } = await postJson(
    '/api/auth/email/complete',
    { token, separateAccount: options.separateAccount },
    z.catch(z.object({ returnTo: z.string() }), { returnTo: '/' }),
    'Unable to sign in with this link.',
  );
  return returnTo;
}

/** Switches to another Cloudflare account this person builds in (their own, or a space they collaborate in). */
export async function switchWorkspace(connectionId: string): Promise<boolean> {
  await postJson('/api/context', { connectionId }, noContentSchema, 'Unable to switch accounts.');
  window.location.assign('/');
  return true;
}

export function createCloudflareReturnURL(returnURL = window.location.href, origin = window.location.origin): string {
  const expectedOrigin = new URL(origin).origin;
  try {
    const requested = new URL(returnURL, expectedOrigin);
    if (requested.origin === expectedOrigin && !requested.pathname.startsWith('//')) {
      requested.searchParams.delete(CLOUDFLARE_AUTHORIZATION_ERROR_PARAM);
      requested.searchParams.delete(CLOUDFLARE_CONNECT_MESSAGE_PARAM);
      if (requested.pathname === '/settings') {
        const continuation = requested.searchParams.get('continue');
        if (continuation && continuation.startsWith('/') && !continuation.startsWith('//')) {
          const target = new URL(continuation, expectedOrigin);
          if (target.origin === expectedOrigin && !target.pathname.startsWith('//')) {
            return target.toString();
          }
        }
        requested.searchParams.delete('continue');
      }
      return requested.toString();
    }
  } catch {
    // Invalid and external destinations return to the home page.
  }
  return `${expectedOrigin}/`;
}

export async function signOutOfCloudChef(callbackURL = window.location.origin): Promise<boolean> {
  await postJson('/api/auth/sign-out', {}, noContentSchema, 'Unable to sign out of CloudChef.');
  setState({ data: null, isPending: false, error: null });
  window.location.assign(callbackURL);
  return true;
}
