import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { createFileRoute, useLocation } from '@tanstack/react-router';
import * as z from 'zod/mini';
import { Button } from '@ui/Button';
import { BrandLink } from '~/components/BrandLink';
import { SignInPrompt } from '~/components/SignInPrompt';
import { Loading } from '~/components/Loading';
import { LinkButton } from '~/components/ui/LinkButton';
import { authClient } from '~/lib/auth-client';
import { getJson, messageOf, postJson } from '~/lib/json-request';
import { createPrivatePageHead } from '~/lib/social-meta';

const ChooseUsernamePrompt = lazy(() =>
  import('~/components/settings/UsernameForm').then((module) => ({ default: module.ChooseUsernamePrompt })),
);

/**
 * Where `ghostbuild auth login` sends the person: approve the code and their local AI agent or CLI is ready immediately.
 */
export const Route = createFileRoute('/login/device')({
  head: () => createPrivatePageHead('Connect coding agent | GhostBuild', 'Authorize the ghostbuild CLI.'),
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
      <Approve initialCode={code ?? ''} userEmail={session.user.email} />
      <Suspense fallback={null}>
        <ChooseUsernamePrompt />
      </Suspense>
    </>
  );
}

function Approve({ initialCode, userEmail }: { initialCode: string; userEmail: string }) {
  const [code, setCode] = useState(initialCode);
  const [label, setLabel] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'approved'>('idle');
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

  return (
    <div className="app-page-shell flex min-h-svh items-center px-4 py-6">
      <section
        className="app-card mx-auto grid w-full max-w-md gap-4 rounded-2xl p-6"
        aria-labelledby="device-login-heading"
      >
        <BrandLink />
        {state === 'approved' ? (
          <>
            <h1 id="device-login-heading" className="font-display text-2xl font-bold text-content-primary">
              Connected.
            </h1>
            <p className="text-sm text-content-secondary">
              Close this tab and go back to your AI coding agent or terminal—you&apos;re ready to create, save, and
              ship.
            </p>
            <div>
              <LinkButton to="/" variant="neutral" size="sm">
                View your projects
              </LinkButton>
            </div>
          </>
        ) : (
          <form className="grid gap-4" onSubmit={(event) => void approve(event)}>
            <h1 id="device-login-heading" className="font-display text-2xl font-bold text-content-primary">
              Connect your coding agent
            </h1>
            <p className="text-sm text-content-secondary">
              {label ? (
                <>
                  Let <span className="font-medium text-content-primary">{label}</span> work on your GhostBuild projects
                  as <span className="font-medium text-content-primary">{userEmail}</span>.
                </>
              ) : (
                <>
                  Enter the code from your terminal to work on your GhostBuild projects as{' '}
                  <span className="font-medium text-content-primary">{userEmail}</span>.
                </>
              )}
            </p>
            <label className="grid gap-1.5 text-sm">
              <span className="font-medium text-content-primary">Code</span>
              <input
                type="text"
                value={code}
                onChange={(event) => setCode(event.target.value.toUpperCase())}
                placeholder="ABCD-1234"
                autoComplete="off"
                spellCheck={false}
                required
                className="rounded-xl border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-3 py-2 font-mono text-base tracking-widest text-content-primary"
              />
            </label>
            {error ? (
              <p role="alert" className="text-sm text-content-error">
                {error}
              </p>
            ) : null}
            <Button type="submit" variant="primary" size="lg" loading={state === 'busy'} disabled={!code.trim()}>
              Approve connection
            </Button>
          </form>
        )}
      </section>
    </div>
  );
}
