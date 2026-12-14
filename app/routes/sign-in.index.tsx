import { useEffect, useRef, useState } from 'react';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { SignInPrompt } from '~/components/SignInPrompt';
import { Loading } from '~/components/Loading';
import { authClient, signInWithGoogle } from '~/lib/auth-client';
import { messageOf } from '~/lib/json-request';
import { createPrivatePageHead } from '~/lib/social-meta';

const AUTO_SIGN_IN_KEY = 'gb_auto_signin_at';
const AUTO_SIGN_IN_COOLDOWN_MS = 30_000;

export const Route = createFileRoute('/sign-in/')({
  head: () => createPrivatePageHead('Sign in | GhostBuild', 'Sign in to GhostBuild with Google.'),
  component: SignIn,
});

function canAutoStartSignIn(): boolean {
  if (!('window' in globalThis)) {
    return false;
  }
  try {
    const last = Number(window.sessionStorage.getItem(AUTO_SIGN_IN_KEY) ?? '0');
    return !(Number.isFinite(last) && Date.now() - last < AUTO_SIGN_IN_COOLDOWN_MS);
  } catch {
    return false;
  }
}

function markAutoSignInStarted(): void {
  try {
    window.sessionStorage.setItem(AUTO_SIGN_IN_KEY, String(Date.now()));
  } catch {
    // Ignore storage errors.
  }
}

function SignIn() {
  const { data: session, isPending } = authClient.useSession();
  const navigate = useNavigate();
  const [redirecting, setRedirecting] = useState(canAutoStartSignIn);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (session) {
      void navigate({ to: '/' });
    }
  }, [session, navigate]);

  useEffect(() => {
    if (isPending || session || !redirecting || started.current) {
      return;
    }
    started.current = true;
    markAutoSignInStarted();
    void signInWithGoogle(new URL('/', window.location.origin).href).catch((failure) => {
      setError(messageOf(failure, 'Unable to start Google sign-in.'));
      setRedirecting(false);
    });
  }, [isPending, redirecting, session]);

  if (isPending || session) {
    return <Loading />;
  }
  if (redirecting) {
    return <Loading message="Continuing to Google…" />;
  }
  return <SignInPrompt title="Sign in to GhostBuild" initialError={error} returnTo="/" />;
}
