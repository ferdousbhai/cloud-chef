import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { createFileRoute, useLocation } from '@tanstack/react-router';
import * as z from 'zod/mini';
import { Button } from '@ui/Button';
import { BrandLink } from '~/components/BrandLink';
import { SignInPrompt } from '~/components/SignInPrompt';
import { Loading } from '~/components/Loading';
import { LinkButton } from '~/components/ui/LinkButton';
import {
  authClient,
  createCloudflareReturnURL,
  ReauthenticationRequiredError,
  signInWithCloudflare,
} from '~/lib/auth-client';
import { getJson, messageOf, postJson } from '~/lib/json-request';
import { createPrivatePageHead } from '~/lib/social-meta';

const ChooseUsernamePrompt = lazy(() =>
  import('~/components/settings/UsernameForm').then((module) => ({ default: module.ChooseUsernamePrompt })),
);
const ReauthenticatePrompt = lazy(() =>
  import('~/components/settings/ReauthenticatePrompt').then((module) => ({ default: module.ReauthenticatePrompt })),
);

/**
 * Where `cloudchef auth login` sends the person: they approve the code, get a command-line token, and—if they
 * haven't connected Cloudflare yet—can finish that step right here instead of hitting an error on their first build.
 */
export const Route = createFileRoute('/login/device')({
  head: () => createPrivatePageHead('Connect coding agent | CloudChef', 'Authorize the cloudchef CLI.'),
  component: DeviceLogin,
});

function DeviceLogin() {
  const { data: session, isPending } = authClient.useSession();
  const searchStr = useLocation({ select: (location) => location.searchStr });
  const rawCode = new URLSearchParams(searchStr).get('code');
  const code = rawCode !== null && rawCode.length <= 20 ? rawCode : undefined;
  if (isPending) {
    return <Loading />;
  }
  if (!session) {
    return (
      <SignInPrompt
        title="Sign in to connect your coding agent."
        returnTo={`/login/device${code ? `?code=${encodeURIComponent(code)}` : ''}`}
      />
    );
  }
  return (
    <>
      <Approve initialCode={code ?? ''} hasCloudflare={Boolean(session.context)} />
      <Suspense fallback={null}>
        <ChooseUsernamePrompt />
      </Suspense>
    </>
  );
}

function Approve({ initialCode, hasCloudflare }: { initialCode: string; hasCloudflare: boolean }) {
  const [code, setCode] = useState(initialCode);
  const [label, setLabel] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'approved'>('idle');
  const [connecting, setConnecting] = useState(false);
  const [reauthReason, setReauthReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialCode) {
      return undefined;
    }
    let canceled = false;
    getJson(`/api/command-line/login/describe?code=${encodeURIComponent(initialCode)}`, z.object({ label: z.string() }))
      .then((described) => {
        if (!canceled) {
          setLabel(described.label);
        }
      })
      .catch((failure) => {
        if (!canceled) {
          setError(messageOf(failure, 'That code could not be checked.'));
        }
      });
    return () => {
      canceled = true;
    };
  }, [initialCode]);

  const approve = async (event: FormEvent) => {
    event.preventDefault();
    setState('busy');
    setError(null);
    try {
      await postJson(
        '/api/command-line/login/approve',
        { userCode: code.trim() },
        z.object({ approved: z.literal(true) }),
      );
      setState('approved');
    } catch (failure) {
      setError(messageOf(failure, 'Could not authorize the command line. Try again.'));
      setState('idle');
    }
  };

  const connectCloudflare = async () => {
    setConnecting(true);
    setError(null);
    try {
      await signInWithCloudflare(createCloudflareReturnURL(new URL('/', window.location.origin).href));
    } catch (failure) {
      if (failure instanceof ReauthenticationRequiredError) {
        setReauthReason(failure.message);
      } else {
        setError(messageOf(failure, 'Could not connect Cloudflare. Try again.'));
      }
      setConnecting(false);
    }
  };

  return (
    <div className="app-page-shell flex min-h-svh items-center px-4 py-6">
      <section className="app-card mx-auto grid w-full max-w-md gap-4 p-6" aria-labelledby="device-login-heading">
        <BrandLink />
        {state === 'approved' ? (
          hasCloudflare ? (
            <>
              <h1 id="device-login-heading" className="font-display text-2xl font-bold text-content-primary">
                Connected.
              </h1>
              <p className="text-sm text-content-secondary">
                Close this tab and go back to Antigravity or your terminal—you&apos;re ready to build and ship.
              </p>
              <div>
                <LinkButton to="/" variant="neutral" size="sm">
                  View your projects
                </LinkButton>
              </div>
            </>
          ) : (
            <>
              <h1 id="device-login-heading" className="font-display text-2xl font-bold text-content-primary">
                Connected — one last step.
              </h1>
              <p className="text-sm text-content-secondary">
                Connect your Cloudflare account so your code and shipped apps live in your own account (Cloudflare
                Workers Paid starts at $5/mo).
              </p>
              {error ? (
                <p className="text-sm text-content-error" role="alert">
                  {error}
                </p>
              ) : null}
              {reauthReason ? (
                <Suspense fallback={null}>
                  <ReauthenticatePrompt
                    className="text-sm text-content-secondary"
                    reason={reauthReason}
                    next="connect Cloudflare"
                    onError={setError}
                  />
                </Suspense>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="primary" size="sm" loading={connecting} onClick={() => void connectCloudflare()}>
                    Connect Cloudflare
                  </Button>
                </div>
              )}
              <p className="text-xs text-content-tertiary">
                Only working on a project someone shared with you? Skip this and close the tab.
              </p>
            </>
          )
        ) : (
          <form className="grid gap-4" onSubmit={(event) => void approve(event)}>
            <h1 id="device-login-heading" className="font-display text-2xl font-bold text-content-primary">
              Connect your coding agent?
            </h1>
            <p className="text-sm text-content-secondary">
              {label ? (
                <>
                  Allow <span className="text-content-primary">{label}</span> to save, manage, and ship your projects.
                </>
              ) : (
                'Allows the cloudchef CLI to save, manage, and ship your projects.'
              )}
            </p>
            <label className="grid gap-1 text-sm text-content-secondary">
              Code from your terminal
              <input
                className="rounded-md border border-bolt-elements-borderColor bg-transparent px-3 py-2 font-mono text-lg tracking-widest text-content-primary"
                value={code}
                maxLength={20}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setCode(event.target.value)}
              />
            </label>
            {error ? (
              <p className="text-sm text-content-error" role="alert">
                {error}
              </p>
            ) : null}
            <Button type="submit" variant="primary" loading={state === 'busy'} disabled={code.trim() === ''}>
              Approve connection
            </Button>
          </form>
        )}
      </section>
    </div>
  );
}
