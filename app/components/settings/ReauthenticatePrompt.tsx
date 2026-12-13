import { useState, type ReactNode } from 'react';
import { Button } from '@ui/Button';
import { GoogleMark } from '~/components/SignInPrompt';
import { authClient, signInWithGoogle } from '~/lib/auth-client';
import { messageOf } from '~/lib/json-request';
import { recordReauthenticatingUser } from '~/lib/reauthentication';
import { classNames } from '~/utils/classNames';

/**
 * Prompts for a fresh Google sign-in before sensitive account actions (export or deletion).
 */
export function ReauthenticatePrompt({
  reason,
  onError,
  className,
  children,
}: {
  reason: string;
  next?: string;
  onError: (message: string | null) => void;
  className?: string;
  children?: ReactNode;
}) {
  const { data: session } = authClient.useSession();
  const [busy, setBusy] = useState(false);

  const continueWithGoogle = async () => {
    setBusy(true);
    onError(null);
    if (session) {
      recordReauthenticatingUser(session.user.id);
    }
    try {
      await signInWithGoogle(window.location.href);
    } catch (failure) {
      onError(messageOf(failure, 'Unable to sign in again.'));
      setBusy(false);
    }
  };

  return (
    <div role="status" className={classNames('grid gap-2', className)}>
      <p>{reason}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="neutral" loading={busy} onClick={() => void continueWithGoogle()}>
          <GoogleMark />
          Continue with Google
        </Button>
        {children}
      </div>
    </div>
  );
}
