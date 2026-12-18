import { lazy, Suspense, useEffect, useState } from 'react';
import { createFileRoute, useLocation } from '@tanstack/react-router';
import * as z from 'zod/mini';
import { Button } from '@ui/Button';
import { BrandLink } from '~/components/BrandLink';
import { Loading } from '~/components/Loading';
import { SignInPrompt } from '~/components/SignInPrompt';
import { authClient } from '~/lib/auth-client';
import { getJson, messageOf, postJson } from '~/lib/json-request';
import { createPrivatePageHead } from '~/lib/social-meta';

const ChooseUsernamePrompt = lazy(() =>
  import('~/components/settings/UsernameForm').then((module) => ({ default: module.ChooseUsernamePrompt })),
);

const describeSchema = z.object({
  clientName: z.string(),
  redirectHost: z.string(),
  scope: z.string(),
});

const decisionSchema = z.object({
  redirectTo: z.string(),
});

type DescribedApp = z.infer<typeof describeSchema>;

/**
 * OAuth 2.1 consent page for remote MCP clients (Gemini, Claude, Antigravity, ChatGPT/Codex, Chrome extensions).
 */
export const Route = createFileRoute('/oauth/authorize')({
  head: () => createPrivatePageHead('Connect app | GhostBuild', 'Authorize an AI app to use GhostBuild.'),
  component: OAuthAuthorizePage,
});

function OAuthAuthorizePage() {
  const { data: session, isPending } = authClient.useSession();
  const searchStr = useLocation({ select: (location) => location.searchStr });

  if (isPending) {
    return <Loading />;
  }
  if (!session) {
    return <SignInPrompt title="Sign in to connect your app." returnTo={`/oauth/authorize${searchStr}`} />;
  }
  return (
    <>
      <ConsentCard searchStr={searchStr} userEmail={session.user.email} />
      <Suspense fallback={null}>
        <ChooseUsernamePrompt />
      </Suspense>
    </>
  );
}

function ConsentCard({ searchStr, userEmail }: { searchStr: string; userEmail: string }) {
  const [described, setDescribed] = useState<DescribedApp | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let canceled = false;
    getJson(`/api/oauth/authorize/describe${searchStr}`, describeSchema)
      .then((loaded) => {
        if (!canceled) {
          setDescribed(loaded);
          setLoadError(null);
        }
      })
      .catch((failure) => {
        if (!canceled) {
          setLoadError(messageOf(failure, 'This authorization link is invalid or incomplete.'));
        }
      });
    return () => {
      canceled = true;
    };
  }, [searchStr]);

  const submit = async (decision: 'allow' | 'deny') => {
    const params = new URLSearchParams(searchStr);
    setBusy(decision);
    setActionError(null);
    try {
      const answer = await postJson(
        '/api/oauth/authorize/approve',
        {
          client_id: params.get('client_id') ?? '',
          redirect_uri: params.get('redirect_uri') ?? '',
          response_type: 'code',
          code_challenge: params.get('code_challenge') ?? '',
          code_challenge_method: 'S256',
          state: params.get('state'),
          scope: params.get('scope'),
          resource: params.get('resource'),
          decision,
        },
        decisionSchema,
      );
      window.location.assign(answer.redirectTo);
    } catch (failure) {
      setActionError(messageOf(failure, 'Could not complete authorization. Try again.'));
      setBusy(null);
    }
  };

  return (
    <div className="app-page-shell flex min-h-svh items-center px-4 py-6">
      <section
        className="app-card mx-auto grid w-full max-w-md gap-4 rounded-2xl p-6"
        aria-labelledby="oauth-authorize-heading"
      >
        <BrandLink />
        {loadError ? (
          <>
            <h1 id="oauth-authorize-heading" className="font-display text-2xl font-bold text-content-primary">
              Connection link invalid
            </h1>
            <p role="alert" className="text-sm text-content-error">
              {loadError}
            </p>
          </>
        ) : !described ? (
          <p className="text-sm text-content-secondary" role="status">
            Checking app details…
          </p>
        ) : (
          <>
            <h1 id="oauth-authorize-heading" className="font-display text-2xl font-bold text-content-primary">
              Connect {described.clientName}
            </h1>
            <p className="text-sm text-content-secondary">
              Allow <span className="font-medium text-content-primary">{described.clientName}</span> (
              <span className="font-mono text-xs">{described.redirectHost}</span>) to read, save, and ship GhostBuild
              projects as <span className="font-medium text-content-primary">{userEmail}</span>.
            </p>
            <p className="text-xs text-content-tertiary">You can disconnect this app anytime in Settings.</p>
            {actionError ? (
              <p role="alert" className="text-sm text-content-error">
                {actionError}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                variant="primary"
                size="lg"
                className="flex-1"
                loading={busy === 'allow'}
                disabled={busy !== null}
                onClick={() => void submit('allow')}
              >
                Allow
              </Button>
              <Button
                type="button"
                variant="neutral"
                size="lg"
                loading={busy === 'deny'}
                disabled={busy !== null}
                onClick={() => void submit('deny')}
              >
                Cancel
              </Button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
