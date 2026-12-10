import { useEffect } from 'react';
import { authClient, signInWithGoogle } from '~/lib/auth-client';
import { accountNoticeReturnURL } from '~/lib/sign-in-account-notice';

export function ProveWithGoogle() {
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);

  useEffect(() => {
    if (isPending) {
      return;
    }
    const returnTo = accountNoticeReturnURL(window.location.href, false);
    // Taken off the address first, so coming back, or Google failing to start, never starts it again.
    window.history.replaceState(window.history.state, '', returnTo);
    if (signedIn) {
      void signInWithGoogle(returnTo).catch(() => {
        // They are signed in either way; Google can be tried again from the sign-in page another time.
      });
    }
  }, [signedIn, isPending]);

  return null;
}
