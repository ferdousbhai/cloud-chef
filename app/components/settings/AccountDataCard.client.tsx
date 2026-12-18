import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Button } from '@ui/Button';
import { Modal } from '@ui/Modal';
import { buttonClassNames } from '~/components/ui/primitives/Button';
import { TextInput } from '@ui/TextInput';
import { ACCOUNT_DELETION_CONFIRMATION, accountExportSectionLabel } from '~/lib/account-data';
import { authClient } from '~/lib/auth-client';
import { forgetReauthenticatingUser, reauthenticationSwitchedAccount } from '~/lib/reauthentication';
import { ReauthenticatePrompt } from './ReauthenticatePrompt';
import { errorFeedback, FeedbackLine } from './Feedback';
import { SettingsCard } from './SettingsLayout';
import * as z from 'zod/mini';
import { postJson, RequestError } from '~/lib/json-request';
import { saveBlob } from '~/lib/save-blob';

/** What erasing the account reports about what it could not do itself. */
const accountDeletionSchema = z.looseObject({
  cloudflareAuthorizationRevoked: z.catch(z.optional(z.nullable(z.boolean())), undefined),
  cloudflareAuthorizationsKept: z.catch(
    z.optional(z.array(z.object({ teams: z.array(z.string()), someoneElsesOwnSpace: z.boolean() }))),
    undefined,
  ),
  workspacesLeftIn: z.catch(z.optional(z.array(z.string())), undefined),
});

const CLOUDFLARE_OAUTH_AUTHORIZATIONS_URL = 'https://dash.cloudflare.com/?to=/profile/access-management/authorization';

/** Who still builds in a Cloudflare account whose authorization erasure kept for them. */
type KeptAuthorization = { teams: string[]; someoneElsesOwnSpace: boolean };

type DeletionPhase = 'idle' | 'confirming' | 'deleting' | 'reauthenticate' | 'deleted';
type ExportPhase = 'idle' | 'downloading' | 'reauthenticate' | 'downloaded';

/** The file the account export is saved as. */
const ACCOUNT_EXPORT_FILENAME = 'ghostbuild-account-export.json';

export function AccountDataCard() {
  const { data: session } = authClient.useSession();
  const [phase, setPhase] = useState<DeletionPhase>('idle');
  const [confirmation, setConfirmation] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  // Whether Cloudflare confirmed every revocation erasure asked for; null when it asked for none.
  const [revoked, setRevoked] = useState<boolean | null>(null);
  const [workspacesLeftIn, setWorkspacesLeftIn] = useState<string[]>([]);
  const [kept, setKept] = useState<KeptAuthorization[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [exportPhase, setExportPhase] = useState<ExportPhase>('idle');
  const [exportError, setExportError] = useState<string | null>(null);
  const [unavailableSections, setUnavailableSections] = useState<string[]>([]);
  const confirmed = confirmation.trim() === ACCOUNT_DELETION_CONFIRMATION && acknowledged;

  const downloadAccountData = async () => {
    setExportPhase('downloading');
    setExportError(null);
    setUnavailableSections([]);
    try {
      const response = await fetch('/api/account/export', { method: 'POST', credentials: 'same-origin' });
      // The saved file is the server's own bytes rather than a re-serialization, so
      // what the user keeps is exactly what CloudChef said it held.
      const exportDocument = await response.text();
      const payload = parseExportPayload(exportDocument);
      if (!response.ok) {
        setExportPhase(payload?.code === 'reauthentication_required' ? 'reauthenticate' : 'idle');
        setExportError(
          payload?.code === 'reauthentication_required' ? null : (payload?.error ?? 'Unable to export your data.'),
        );
        return;
      }
      saveBlob(new Blob([exportDocument], { type: 'application/json' }), ACCOUNT_EXPORT_FILENAME);
      setUnavailableSections(payload?.unavailableSections ?? []);
      setExportPhase('downloaded');
    } catch {
      setExportPhase('idle');
      setExportError('Unable to reach GhostBuild. Check your connection and try again.');
    }
  };

  const requestDeletion = async () => {
    setPhase('deleting');
    setError(null);
    try {
      const deleted = await postJson(
        '/api/account/delete',
        { confirmation: confirmation.trim(), acknowledgeCloudflareResourcesRetained: acknowledged },
        accountDeletionSchema,
        'Unable to delete.',
      );
      setRevoked(deleted.cloudflareAuthorizationRevoked ?? null);
      setWorkspacesLeftIn(deleted.workspacesLeftIn ?? []);
      setKept(deleted.cloudflareAuthorizationsKept ?? []);
      setPhase('deleted');
    } catch (failure) {
      const reauthenticate = failure instanceof RequestError && failure.code === 'reauthentication_required';
      setPhase(reauthenticate ? 'reauthenticate' : 'confirming');
      setError(
        reauthenticate
          ? null
          : failure instanceof RequestError
            ? failure.message
            : 'Unable to reach GhostBuild. Check your connection and try again.',
      );
    }
  };

  const cancelDeletion = () => {
    setPhase('idle');
    setConfirmation('');
    setAcknowledged(false);
    setError(null);
  };

  // A fresh sign-in that landed in another account than the one that asked for it: export and
  // erasure would act on that other account, so they wait until the person signs back in.
  // Read once the session names the person, then spent.
  const [switchedAccount, setSwitchedAccount] = useState(false);
  const [checkedFor, setCheckedFor] = useState<string | null>(null);
  const userId = session?.user.id ?? null;
  if (userId && checkedFor !== userId) {
    setCheckedFor(userId);
    setSwitchedAccount((switched) => switched || reauthenticationSwitchedAccount(userId));
  }
  useEffect(() => {
    if (checkedFor) {
      forgetReauthenticatingUser();
    }
  }, [checkedFor]);

  const deletionControls =
    phase === 'reauthenticate' ? (
      <ReauthenticatePrompt
        className="text-sm text-content-secondary"
        reason="Sign in again to confirm it is you, then return here and delete again."
        next="return here and delete again"
        onError={setError}
      >
        {/* Signed in again elsewhere (an emailed link opened in another tab): delete from here. */}
        <Button
          size="sm"
          variant="danger"
          disabled={!confirmed || switchedAccount}
          onClick={() => void requestDeletion()}
        >
          Permanently delete
        </Button>
        <Button size="sm" variant="neutral" onClick={cancelDeletion}>
          Cancel
        </Button>
      </ReauthenticatePrompt>
    ) : (
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="neutral" disabled={phase === 'deleting'} onClick={cancelDeletion}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="danger"
          loading={phase === 'deleting'}
          disabled={!confirmed || phase === 'deleting' || switchedAccount}
          onClick={() => void requestDeletion()}
        >
          Permanently delete
        </Button>
      </div>
    );

  return (
    <SettingsCard
      id="your-data"
      title="Your data"
      description="Download a copy of your account data or permanently delete your account."
    >
      {switchedAccount && session ? (
        <p className="mt-3 text-sm text-bolt-elements-icon-error" role="alert">
          You signed in again as {session.user.email}, a different account than the one you started with. Export and
          deletion are off here so they can&apos;t act on the wrong account; sign out and back in as the account you
          meant.
        </p>
      ) : null}

      <ul className="mt-4 grid divide-y divide-bolt-elements-borderColor rounded-md border border-bolt-elements-borderColor">
        <li className="grid min-w-0 gap-2 p-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
            <div className="min-w-0 flex-1 basis-52">
              <h3 className="text-sm font-medium text-content-primary">Account data</h3>
              <p className="text-xs text-content-tertiary">Your profile, projects, and activity, saved as a file.</p>
            </div>
            <Button
              size="sm"
              variant="neutral"
              loading={exportPhase === 'downloading'}
              disabled={exportPhase === 'downloading' || switchedAccount}
              onClick={() => void downloadAccountData()}
            >
              Download account data
            </Button>
          </div>
          <details className="text-xs text-content-secondary">
            <summary className="cursor-pointer text-content-secondary">What’s included?</summary>
            <p className="mt-1">
              Your profile and email, project list and collaborators, connected GitHub accounts, comments, and sign-in
              history. Passwords and secrets are never included.
            </p>
            <p className="mt-2">
              You can download any app’s files anytime with <strong>Download ZIP</strong>.
            </p>
          </details>
          {exportPhase === 'reauthenticate' ? (
            <ReauthenticatePrompt
              className="text-sm text-content-secondary"
              reason="Sign in again to confirm it is you, then download again."
              next="download again"
              onError={setExportError}
            />
          ) : null}
          {unavailableSections.length > 0 ? (
            <p className="text-sm text-bolt-elements-icon-error" role="alert">
              GhostBuild could not read {unavailableSections.map(accountExportSectionLabel).join(', ')}, so{' '}
              <code>{ACCOUNT_EXPORT_FILENAME}</code> is not a complete copy and says so inside. Try again, and if it
              keeps failing contact <Link to="/support">Support</Link>.
            </p>
          ) : exportPhase === 'downloaded' ? (
            <p className="text-sm text-content-secondary" role="status">
              Saved <code>{ACCOUNT_EXPORT_FILENAME}</code>.
            </p>
          ) : null}
          <FeedbackLine feedback={errorFeedback(exportError)} className="" />
        </li>
        <li className="min-w-0 p-3">
          <h3 className="text-sm font-medium text-content-primary">Project files</h3>
          <p className="text-xs text-content-tertiary">
            Use <strong>Download ZIP</strong> in any project’s menu or Files tab.
          </p>
        </li>
        <li className="min-w-0 p-3">
          <details className="text-xs text-content-tertiary">
            <summary className="cursor-pointer text-sm font-medium text-content-primary">Clear this browser</summary>
            <p className="mt-1">
              Clear this site’s data in your browser settings to remove cookies and saved preferences in each browser
              you used.
            </p>
          </details>
        </li>
      </ul>
      <p className="mt-2 text-xs text-content-tertiary">
        What GhostBuild keeps:{' '}
        <Link className="underline" to="/privacy">
          Privacy notice
        </Link>
        . Other requests:{' '}
        <Link className="underline" to="/support">
          Support
        </Link>
        .
      </p>

      <div className="mt-5 rounded-md border border-red-600/40 p-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1 basis-52">
            <h3 className="text-sm font-medium text-content-primary">Delete your GhostBuild account</h3>
            <p className="text-xs text-content-tertiary">
              Permanently deletes your profile, sign-in sessions, and account records.
            </p>
          </div>
          <Button size="sm" variant="danger" onClick={() => setPhase('confirming')}>
            Delete account
          </Button>
        </div>
      </div>
      {phase === 'deleted' ? (
        // Nothing closes it but Done: the Settings behind it belong to an account that no longer exists.
        <Modal title="Your GhostBuild account is deleted">
          <div className="grid gap-2 text-sm text-content-secondary" role="status">
            {revoked !== null || kept.length > 0 || workspacesLeftIn.length > 0 ? (
              <>
                <p>
                  You are signed out. GhostBuild deleted your account identity, sessions,{' '}
                  {kept.length === 0
                    ? 'encrypted credentials, '
                    : revoked === null
                      ? ''
                      : 'the encrypted credentials it no longer uses, '}
                  your Cloudflare connection details, and your organization memberships.
                </p>
                {workspacesLeftIn.length > 0 ? (
                  <p className="text-bolt-elements-icon-error">
                    Your project files couldn&apos;t be deleted from the Cloudflare account of{' '}
                    {workspacesLeftIn.join(', ')}; ask its admins to remove them there.
                  </p>
                ) : null}
                {kept.map((account, index) => (
                  <p key={index}>
                    GhostBuild kept its access to a Cloudflare account you built in, instead of removing it, because{' '}
                    {keptForText(account)} still {builders(account) === 1 ? 'builds' : 'build'} there with it. If that
                    access was given with your Cloudflare login and you remove it in the Cloudflare dashboard, they lose
                    it too until one of them connects Cloudflare again.
                  </p>
                ))}
                {revoked === false ? (
                  <p>
                    Cloudflare did not confirm that GhostBuild’s access was removed
                    {kept.length > 0 ? ' from your other Cloudflare accounts' : ''}. If that access was given with your
                    Cloudflare login, remove it in the Cloudflare dashboard under{' '}
                    <strong>Profile → Manage OAuth authorizations</strong> (
                    <a className="underline" href={CLOUDFLARE_OAUTH_AUTHORIZATIONS_URL}>
                      open OAuth authorizations
                    </a>
                    ).
                  </p>
                ) : revoked === true ? (
                  <p>
                    Cloudflare confirmed that GhostBuild’s access was removed
                    {kept.length > 0 ? ' from your other Cloudflare accounts' : ''}.
                  </p>
                ) : null}
                <p>
                  Resources GhostBuild deployed are still in the Cloudflare accounts they were deployed to, and still
                  billed to them. Clear this browser’s site data to remove cookies and preferences.
                </p>
              </>
            ) : (
              <>
                <p>You are signed out. GhostBuild deleted your profile, sign-in sessions, and account records.</p>
                <p>Clear this browser’s site data to remove cookies and preferences.</p>
              </>
            )}
            <div>
              {/* A full page load: nothing of the erased account's Settings stays on screen. */}
              <a className={buttonClassNames({ variant: 'primary', size: 'md' })} href="/">
                Done
              </a>
            </div>
          </div>
        </Modal>
      ) : null}
      {phase === 'confirming' || phase === 'deleting' || phase === 'reauthenticate' ? (
        <Modal title="Delete your GhostBuild account?" onClose={phase === 'deleting' ? undefined : cancelDeletion}>
          <div className="grid gap-3 text-sm text-content-secondary">
            <p>
              Permanently deletes your GhostBuild profile, account records, and sign-in sessions. Signing in again
              creates a fresh account.
            </p>
            <ul className="grid list-disc gap-1.5 pl-5">
              <li>
                <strong className="text-content-primary">Delete any live apps you want taken down first.</strong> Once
                your account is deleted, GhostBuild can&apos;t manage them for you.
              </li>
              <li>
                You lose access to shared projects; apps you helped with stay with their owners. If you&apos;re a
                space&apos;s only admin, make someone else an admin first.
              </li>
              <li>Browser data is not cleared.</li>
            </ul>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
              />
              <span>
                I understand this can’t be undone, and any live apps I didn’t delete first will no longer be managed
                under my account.
              </span>
            </label>
            <label className="grid gap-1">
              <span>
                Type <code>{ACCOUNT_DELETION_CONFIRMATION}</code> to confirm.
              </span>
              <TextInput
                value={confirmation}
                autoComplete="off"
                aria-label="Deletion confirmation phrase"
                onChange={(event) => setConfirmation(event.target.value)}
              />
            </label>
            {deletionControls}
            <FeedbackLine feedback={errorFeedback(error)} className="" />
          </div>
        </Modal>
      ) : null}
    </SettingsCard>
  );
}

/** Who an authorization was kept for, in words: teams by name, and someone else's own space without saying whose. */
function keptForText(account: KeptAuthorization): string {
  const who = [
    ...account.teams.map((team) => `the account ${team}`),
    ...(account.someoneElsesOwnSpace ? ['another person working on their own'] : []),
  ];
  return who.length <= 1 ? (who[0] ?? 'someone else') : `${who.slice(0, -1).join(', ')} and ${who.at(-1)}`;
}

function builders(account: KeptAuthorization): number {
  return account.teams.length + (account.someoneElsesOwnSpace ? 1 : 0);
}

const accountExportPayloadSchema = z.looseObject({
  code: z.catch(z.optional(z.string()), undefined),
  error: z.catch(z.optional(z.string()), undefined),
  unavailableSections: z.catch(z.optional(z.array(z.string())), undefined),
});

function parseExportPayload(exportDocument: string) {
  try {
    return accountExportPayloadSchema.safeParse(JSON.parse(exportDocument)).data ?? null;
  } catch {
    return null;
  }
}
