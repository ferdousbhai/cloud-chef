import { useEffect } from 'react';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { SignInPrompt } from '~/components/SignInPrompt';
import { Loading } from '~/components/Loading';
import { authClient } from '~/lib/auth-client';
import { createPrivatePageHead } from '~/lib/social-meta';

export const Route = createFileRoute('/sign-in/')({
  head: () => createPrivatePageHead('Sign in | GhostBuild', 'Sign in to GhostBuild with Google.'),
  component: SignIn,
});

function SignIn() {
  const { data: session, isPending } = authClient.useSession();
  const navigate = useNavigate();

  useEffect(() => {
    if (session) {
      void navigate({ to: '/' });
    }
  }, [session, navigate]);

  if (isPending || session) {
    return <Loading />;
  }
  return (
    <SignInPrompt
      title="Sign in to GhostBuild"
      description="Your visual home for code, live apps, and projects you build with AI."
      returnTo="/"
    />
  );
}
