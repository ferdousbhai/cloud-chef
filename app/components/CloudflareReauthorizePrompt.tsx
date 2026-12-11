import { useState } from 'react';
import { Button } from '@ui/Button';
import { ReauthenticatePrompt } from '~/components/settings/ReauthenticatePrompt';
import {
  authClient,
  createCloudflareReturnURL,
  ReauthenticationRequiredError,
  signInWithCloudflare,
} from '~/lib/auth-client';
import { needsCloudflareReauthorization, noteCloudflareReauthorization } from '~/lib/cloudflare/reauthorization';
import { messageOf } from '~/lib/json-request';
import { classNames } from '~/utils/classNames';

export { needsCloudflareReauthorization, noteCloudflareReauthorization };

const OPEN_ACCOUNT = 'connect to your Cloudflare account';

function reauthorizeCloudflareMessage(blocked = OPEN_ACCOUNT): string {
  return `CloudChef needs a few more Cloudflare permissions before it can ${blocked}. Reauthorize Cloudflare to approve them.`;
}

function askAdminToReauthorizeMessage(blocked = OPEN_ACCOUNT): string {
  return `CloudChef needs a few more Cloudflare permissions before it can ${blocked}. Ask the account's admin to reauthorize Cloudflare.`;
}

export const REAUTHORIZE_CLOUDFLARE_MESSAGE = reauthorizeCloudflareMessage();
export const ASK_ADMIN_TO_REAUTHORIZE_MESSAGE = askAdminToReauthorizeMessage();

/**
 * The one prompt shown where Cloudflare permissions a release added block an action: a single button that
 * reauthorizes the connection being worked in (the person's own, or the team's for its admin). A team member who
 * isn't an admin can't grant them, so is told who can.
 */
export function CloudflareReauthorizePrompt({ blocked, className }: { blocked?: string; className?: string }) {
  const { data: session } = authClient.useSession();
  const space = session?.context ?? null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signInAgain, setSignInAgain] = useState<string | null>(null);

  const reauthorize = async () => {
    setBusy(true);
    setError(null);
    try {
      if (
        !(await signInWithCloudflare(
          createCloudflareReturnURL(window.location.href),
          space && !space.personal ? { organizationId: space.orgId } : {},
        ))
      ) {
        setBusy(false);
      }
    } catch (cause) {
      if (cause instanceof ReauthenticationRequiredError) {
        setSignInAgain(cause.message);
      } else {
        setError(messageOf(cause, 'Cloudflare couldn’t be reached. Try again.'));
      }
      setBusy(false);
    }
  };

  const canGrant = space === null || space.role === 'admin';
  return (
    <div
      role="status"
      aria-label="Cloudflare permissions needed"
      className={classNames(
        'grid justify-items-start gap-3 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-4 text-sm text-content-secondary',
        className,
      )}
    >
      <p className="text-content-primary">
        {canGrant ? reauthorizeCloudflareMessage(blocked) : askAdminToReauthorizeMessage(blocked)}
      </p>
      {!canGrant ? null : signInAgain ? (
        <ReauthenticatePrompt
          reason={signInAgain}
          next="select Reauthorize Cloudflare again"
          onError={setError}
          className="text-content-secondary"
        />
      ) : (
        <Button size="sm" variant="primary" loading={busy} onClick={() => void reauthorize()}>
          Reauthorize Cloudflare
        </Button>
      )}
      {error ? (
        <p className="text-bolt-elements-icon-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
