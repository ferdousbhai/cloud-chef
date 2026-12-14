import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as z from 'zod/mini';
import { createFileRoute, useLocation } from '@tanstack/react-router';
import { Button } from '@ui/Button';
import { BrandLink } from '~/components/BrandLink';
import { GoogleMark, SessionCheckError } from '~/components/SignInPrompt';
import { Loading } from '~/components/Loading';
import { authClient, signInWithGoogle, signOutOfCloudChef } from '~/lib/auth-client';
import { createPrivatePageHead } from '~/lib/social-meta';
import { messageOf, postJson } from '~/lib/json-request';

type Invitation = {
  projectName: string;
  inviterName: string;
  email: string;
  role: 'view' | 'edit';
};

/**
 * Where a project's emailed invitation lands. Signing in with Google opens it immediately.
 */
export const Route = createFileRoute('/shared')({
  head: () =>
    createPrivatePageHead('A project shared with you | GhostBuild', 'Open a project someone shared with you.'),
  component: Shared,
});

function Shared() {
  const searchStr = useLocation({ select: (location) => location.searchStr });
  const token = new URLSearchParams(searchStr).get('token') ?? undefined;
  const { data: session, isPending, error: sessionError } = authClient.useSession();
  const [invitation, setInvitation] = useState<Invitation | 'invalid' | null>(token ? null : 'invalid');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (token) {
      const invitationSchema: z.ZodMiniType<Invitation> = z.object({
        projectName: z.string(),
        inviterName: z.string(),
        email: z.string(),
        role: z.enum(['view', 'edit']),
      });
      void postJson('/api/project-invitations/describe', { token }, invitationSchema).then(setInvitation, () =>
        setInvitation('invalid'),
      );
    }
  }, [token]);

  const accept = async () => {
    if (!token) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const accepted = await postJson(
        '/api/project-invitations/accept',
        { token },
        z.object({
          projectId: z.string(),
          fullName: z.nullable(z.string()),
          role: z.enum(['view', 'edit']),
        }),
      );
      const destination = accepted.fullName ? `/${accepted.fullName}` : '/';
      window.location.assign(destination);
      return;
    } catch (refusal) {
      setError(messageOf(refusal, 'This invitation could not be opened.'));
    }
    setBusy(false);
  };

  const continueWithGoogle = async (selectAccount = false) => {
    setBusy(true);
    setError(null);
    try {
      await signInWithGoogle(window.location.href, selectAccount ? { selectAccount: true } : undefined);
    } catch (failure) {
      setError(messageOf(failure, 'Unable to start Google sign-in.'));
      setBusy(false);
    }
  };

  const invited = invitation !== null && invitation !== 'invalid' ? invitation : null;
  const signedInAsInvited = session !== null && invited?.email.toLowerCase() === session.user.email.toLowerCase();
  useEffect(() => {
    if (signedInAsInvited && !started.current) {
      started.current = true;
      void accept();
    }
  }, [signedInAsInvited]); // oxlint-disable-line react/exhaustive-deps

  if (!isPending && !session && sessionError) {
    return (
      <SharedCard title="A project shared with you">
        <SessionCheckError className="mt-4" />
      </SharedCard>
    );
  }
  if (isPending || invitation === null) {
    return <Loading message="Opening your invitation…" />;
  }
  if (!invited) {
    return (
      <SharedCard title="This invitation can’t be used">
        <p className="app-page-lede">
          It has been used, cancelled or has expired. Ask the person who shared the project to send it again.
        </p>
      </SharedCard>
    );
  }
  const can =
    invited.role === 'edit'
      ? 'You can view, update, and ship changes to this project right away.'
      : 'You can inspect this project, browse its code, and download it.';
  const title = `${invited.inviterName} shared ${invited.projectName} with you`;

  if (!session) {
    return (
      <SharedCard title={title}>
        <p className="app-page-lede">{can}</p>
        <p className="mt-2 text-xs text-content-secondary">
          Sign in with Google as <span className="font-medium text-content-primary">{invited.email}</span>.
        </p>
        {error ? (
          <p className="mt-3 text-sm text-content-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="mt-5">
          <Button
            size="lg"
            variant="primary"
            className="w-full justify-center gap-2.5 rounded-xl"
            loading={busy}
            onClick={() => void continueWithGoogle()}
          >
            <GoogleMark />
            Continue with Google
          </Button>
        </div>
      </SharedCard>
    );
  }

  if (!signedInAsInvited) {
    return (
      <SharedCard title={title}>
        <p className="app-page-lede">
          This invitation was sent to <span className="font-medium text-content-primary">{invited.email}</span>, and
          you&apos;re signed in as <span className="font-medium text-content-primary">{session.user.email}</span>.
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            onClick={() => void signOutOfCloudChef().then(() => continueWithGoogle(true))}
          >
            Switch Google account
          </Button>
        </div>
      </SharedCard>
    );
  }

  return (
    <SharedCard title={title}>
      <p className="app-page-lede">{error ?? 'Opening your project…'}</p>
      {error ? (
        <div className="mt-4">
          <Button size="sm" variant="primary" loading={busy} onClick={() => void accept()}>
            Try again
          </Button>
        </div>
      ) : null}
    </SharedCard>
  );
}

function SharedCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="app-page-shell flex min-h-svh items-center px-4 py-6">
      <div className="app-card mx-auto w-full max-w-md rounded-2xl p-6">
        <BrandLink className="mb-6" />
        <h1 className="app-page-title mt-0!">{title}</h1>
        {children}
      </div>
    </div>
  );
}
