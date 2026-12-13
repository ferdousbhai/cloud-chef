import { lazy, Suspense, useState, type FormEvent } from 'react';
import { Button } from '@ui/Button';
import { Modal } from '@ui/Modal';
import { Spinner } from '@ui/Spinner';
import { TextInput } from '@ui/TextInput';
import {
  authClient,
  createCloudflareReturnURL,
  ReauthenticationRequiredError,
  signInWithCloudflare,
} from '~/lib/auth-client';
import { workspaceName } from '~/lib/workspace-name';
import { copyProject } from '~/lib/cloudflare/org-projects.client';
import { waitForCopy } from '~/lib/showcase-api';
import { messageOf } from '~/lib/json-request';

const ReauthenticatePrompt = lazy(() =>
  import('~/components/settings/ReauthenticatePrompt').then((module) => ({ default: module.ReauthenticatePrompt })),
);

/**
 * Remixes a project, with its full history, into the person's own Cloudflare account (or a space they run) and opens
 * it. For an invited collaborator who hasn't connected their own Cloudflare account yet, saves the remix as waiting
 * and offers a 1-click Connect Cloudflare step so it is created automatically when they return.
 */
export function CopyProjectDialog({
  project,
  onOpenProject,
  onClose,
}: {
  project: { id: string; name: string };
  /** Opens the new remix's project page (`/<owner>/<slug>`), or home if unnamed. */
  onOpenProject: (fullName: string | null) => void;
  onClose: () => void;
}) {
  const session = authClient.useSession().data;
  const canCreate = Boolean(session?.contexts.some((option) => option.role === 'admin'));
  const account = session?.context ? workspaceName(session.context) : 'your account';
  const [name, setName] = useState(project.name);
  const [copying, setCopying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [reauthReason, setReauthReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = name.trim() || project.name;
    setError(null);
    setCopying(true);
    try {
      if (!canCreate) {
        await waitForCopy(project.id, cleaned);
        setCopying(false);
        setWaiting(true);
        return;
      }
      const copy = await copyProject(project.id, cleaned);
      onOpenProject(copy.fullName);
    } catch (cause) {
      setError(messageOf(cause, 'The remix could not be created. Try again.'));
      setCopying(false);
    }
  };

  const connectCloudflare = async () => {
    setConnecting(true);
    setError(null);
    try {
      await signInWithCloudflare(createCloudflareReturnURL(new URL('/', window.location.origin).href));
    } catch (cause) {
      if (cause instanceof ReauthenticationRequiredError) {
        setReauthReason(cause.message);
      } else {
        setError(messageOf(cause, 'Unable to connect Cloudflare. Try again.'));
      }
      setConnecting(false);
    }
  };

  if (waiting) {
    return (
      <Modal onClose={onClose} title="Your remix is ready to create">
        <div className="grid gap-3 text-sm text-content-secondary">
          <p>
            Connect your Cloudflare account and{' '}
            <span className="font-medium text-content-primary">{name.trim() || project.name}</span> will be created
            automatically when you return. Projects shared with you stay right where they are.
          </p>
          {error ? (
            <p role="alert" className="text-xs text-bolt-elements-icon-error">
              {error}
            </p>
          ) : null}
          {reauthReason ? (
            <Suspense fallback={null}>
              <ReauthenticatePrompt
                className="text-xs text-content-secondary"
                reason={reauthReason}
                next="connect Cloudflare"
                onError={setError}
              />
            </Suspense>
          ) : (
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="neutral" size="sm" onClick={onClose} disabled={connecting}>
                Later
              </Button>
              <Button variant="primary" size="sm" loading={connecting} onClick={() => void connectCloudflare()}>
                Connect Cloudflare
              </Button>
            </div>
          )}
        </div>
      </Modal>
    );
  }

  if (copying) {
    return (
      <Modal title="Remix">
        <div className="grid gap-2 text-sm text-content-secondary" role="status">
          <p className="flex items-center gap-2 font-medium text-content-primary">
            <Spinner /> Creating your remix…
          </p>
          <p>Copying history can take a minute. Keep this page open.</p>
        </div>
      </Modal>
    );
  }

  return (
    <Modal onClose={onClose} title="Remix" description={project.name}>
      <form className="grid gap-3 text-sm" onSubmit={(event) => void submit(event)}>
        <label className="grid gap-1">
          <span className="font-medium text-content-primary">Name</span>
          <TextInput required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <p className="text-content-secondary">
          {canCreate ? (
            <>
              Remixed into <span className="font-medium text-content-primary">{account}</span> with its full history.
            </>
          ) : (
            'Remixes live in your own Cloudflare account. Save this remix name, then connect Cloudflare in one click and we’ll create it automatically.'
          )}
        </p>
        {error !== null ? (
          <p role="alert" className="text-sm text-bolt-elements-icon-error wrap-anywhere">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="neutral" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={name.trim() === ''}>
            {canCreate ? 'Remix' : 'Continue'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
