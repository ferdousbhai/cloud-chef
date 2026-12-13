import { lazy, Suspense, useState, type FormEvent } from 'react';
import { DesktopIcon, GitHubLogoIcon, PlusIcon, UploadIcon } from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { Modal } from '@ui/Modal';
import { TextInput } from '@ui/TextInput';
import { LinkButton } from '~/components/ui/LinkButton';
import {
  authClient,
  createCloudflareReturnURL,
  ReauthenticationRequiredError,
  signInWithCloudflare,
} from '~/lib/auth-client';
import { createProject, openProjectPage } from '~/lib/cloudflare/projects.client';
import { messageOf } from '~/lib/json-request';
import { DESCRIPTION_MAX } from '~/lib/showcase';
import { classNames } from '~/utils/classNames';
import { StartWithAiPrompt } from './AntigravityWalkthrough';

const UploadZipDialog = lazy(() =>
  import('./UploadZipDialog.client').then((module) => ({ default: module.UploadZipDialog })),
);
const ImportFromGitHubDialog = lazy(() =>
  import('./ImportFromGitHubDialog.client').then((module) => ({ default: module.ImportFromGitHubDialog })),
);
const ReauthenticatePrompt = lazy(() =>
  import('~/components/settings/ReauthenticatePrompt').then((module) => ({ default: module.ReauthenticatePrompt })),
);

type CreateMethod = 'ai' | 'blank' | 'github' | 'zip';

/**
 * "New project" modal:
 * - For users with an own/admin Cloudflare account: start with an AI coding agent (default), create a blank project,
 *   import from GitHub, or upload a ZIP.
 * - For invited collaborators who don't have their own Cloudflare account yet: 1-click graduation to connect their
 *   own Cloudflare account while keeping all shared projects intact.
 */
export function ShipAppDialog({
  onClose,
  initialMethod = 'ai',
}: {
  onClose: () => void;
  initialMethod?: CreateMethod;
}) {
  const { data: session } = authClient.useSession();
  const canCreate = Boolean(session?.contexts.some((option) => option.role === 'admin'));
  const [method, setMethod] = useState<CreateMethod>(initialMethod);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [reauthReason, setReauthReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (session && !canCreate) {
    const connectOwnCloudflare = async () => {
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

    return (
      <Modal onClose={onClose} title="Create your own projects">
        <div className="grid gap-4 text-sm">
          <p className="text-content-secondary">
            Projects shared with you stay right where they are. Connect your own Cloudflare account so your code,
            builds, and shipped apps live there.
          </p>
          <div className="grid gap-1.5 rounded-md bg-bolt-elements-background-depth-2 p-3 text-xs text-content-secondary">
            <p className="font-semibold text-content-primary">What happens next</p>
            <ol className="grid list-decimal gap-1 pl-4">
              <li>Sign in to Cloudflare, or create a free account there.</li>
              <li>Turn on Workers Paid if it isn&apos;t on yet (starts at $5/mo, billed by Cloudflare).</li>
              <li>Approve CloudChef and return here ready to start your first project.</li>
            </ol>
          </div>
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
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="neutral" size="sm" onClick={onClose} disabled={connecting}>
                Not now
              </Button>
              <Button variant="primary" size="sm" loading={connecting} onClick={() => void connectOwnCloudflare()}>
                Connect Cloudflare
              </Button>
            </div>
          )}
        </div>
      </Modal>
    );
  }

  if (method === 'zip' && canCreate) {
    return (
      <Suspense fallback={null}>
        <UploadZipDialog onOpenProject={openProjectPage} onClose={onClose} />
      </Suspense>
    );
  }
  if (method === 'github' && canCreate) {
    return (
      <Suspense fallback={null}>
        <ImportFromGitHubDialog
          orgId={session?.context?.orgId ?? null}
          onOpenProject={openProjectPage}
          onClose={onClose}
        />
      </Suspense>
    );
  }

  const submitBlank = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = name.trim();
    if (!cleaned || creating) {
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const created = await createProject({ name: cleaned, description: description.trim() || undefined });
      openProjectPage(created.fullName);
    } catch (cause) {
      setError(messageOf(cause, 'The project could not be created. Try again.'));
      setCreating(false);
    }
  };

  return (
    <Modal onClose={onClose} title="New project">
      <div className="grid gap-4 text-sm">
        <div
          role="tablist"
          aria-label="How to start a project"
          className="grid grid-cols-4 gap-1 rounded-lg bg-bolt-elements-background-depth-2 p-1"
        >
          <MethodTab
            active={method === 'ai'}
            icon={<DesktopIcon className="size-3.5" />}
            label="With AI"
            onClick={() => setMethod('ai')}
          />
          <MethodTab
            active={method === 'blank'}
            icon={<PlusIcon className="size-3.5" />}
            label="Blank"
            onClick={() => setMethod('blank')}
          />
          <MethodTab
            active={method === 'github'}
            icon={<GitHubLogoIcon className="size-3.5" />}
            label="GitHub"
            onClick={() => setMethod('github')}
          />
          <MethodTab
            active={method === 'zip'}
            icon={<UploadIcon className="size-3.5" />}
            label="ZIP"
            onClick={() => setMethod('zip')}
          />
        </div>

        {method === 'ai' ? (
          <StartWithAiPrompt
            promptActions={
              !session ? (
                <LinkButton to="/sign-in" variant="neutral" size="sm" onClick={onClose}>
                  Sign in first
                </LinkButton>
              ) : null
            }
          />
        ) : !canCreate ? (
          <div className="grid gap-3">
            <p className="text-content-secondary">Sign in and connect Cloudflare to create or import projects.</p>
            <div>
              <LinkButton to="/sign-in" variant="primary" size="sm" onClick={onClose}>
                Sign in
              </LinkButton>
            </div>
          </div>
        ) : (
          <form className="grid gap-3" onSubmit={(event) => void submitBlank(event)}>
            <label className="grid gap-1">
              <span className="text-xs font-medium text-content-secondary">Project name</span>
              <TextInput
                required
                autoFocus
                maxLength={80}
                placeholder="my-project"
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={creating}
              />
            </label>
            <label className="grid gap-1">
              <span className="text-xs font-medium text-content-secondary">Description (optional)</span>
              <TextInput
                maxLength={DESCRIPTION_MAX}
                placeholder="What does this project do?"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                disabled={creating}
              />
            </label>
            {error ? (
              <p role="alert" className="text-xs text-bolt-elements-icon-error">
                {error}
              </p>
            ) : null}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="neutral" size="sm" onClick={onClose} disabled={creating}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" loading={creating} disabled={!name.trim()}>
                Create project
              </Button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}

function MethodTab({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={classNames(
        'inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors',
        active
          ? 'bg-bolt-elements-background-depth-1 text-content-primary shadow-xs'
          : 'text-content-secondary hover:text-content-primary',
      )}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}
