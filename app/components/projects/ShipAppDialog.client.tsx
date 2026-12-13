import { lazy, Suspense, useState, type FormEvent } from 'react';
import { CheckIcon, CopyIcon, DesktopIcon, GitHubLogoIcon, PlusIcon, UploadIcon } from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { Modal } from '@ui/Modal';
import { TextInput } from '@ui/TextInput';
import { LinkButton } from '~/components/ui/LinkButton';
import { authClient } from '~/lib/auth-client';
import { buildPersonalProjectPrompt, saveProjectPrompt, shipAppPrompt, workOnAnyProjectPrompt } from '~/lib/ai-prompts';
import { createProject, openProjectPage } from '~/lib/cloudflare/projects.client';
import { messageOf } from '~/lib/json-request';
import { DESCRIPTION_MAX } from '~/lib/showcase';
import { classNames } from '~/utils/classNames';
import { AntigravityWalkthrough } from './AntigravityWalkthrough';

const UploadZipDialog = lazy(() =>
  import('./UploadZipDialog.client').then((module) => ({ default: module.UploadZipDialog })),
);
const ImportFromGitHubDialog = lazy(() =>
  import('./ImportFromGitHubDialog.client').then((module) => ({ default: module.ImportFromGitHubDialog })),
);

type CreateMethod = 'blank' | 'ai' | 'zip' | 'github';
type PromptTask = 'personal' | 'save' | 'ship' | 'existing';

const TERMINAL_COMMANDS = (origin: string) =>
  [`curl -fsSL ${origin}/install.sh | bash`, 'cloudchef auth login', 'cloudchef repo create my-project --push'].join(
    '\n',
  );

/**
 * "New project" modal: create a blank project in one click, start from Antigravity or another AI coding agent,
 * upload a ZIP, or import once from GitHub.
 */
export function ShipAppDialog({ onClose, initialMethod }: { onClose: () => void; initialMethod?: CreateMethod }) {
  const { data: session } = authClient.useSession();
  const canCreate = Boolean(session?.context && session.context.role === 'admin');
  const [method, setMethod] = useState<CreateMethod>(initialMethod ?? (canCreate ? 'blank' : 'ai'));
  const [task, setTask] = useState<PromptTask>('personal');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedTerminal, setCopiedTerminal] = useState(false);

  const origin = window.location.origin;
  const prompt =
    task === 'personal'
      ? buildPersonalProjectPrompt(origin)
      : task === 'save'
        ? saveProjectPrompt(origin)
        : task === 'ship'
          ? shipAppPrompt(origin)
          : workOnAnyProjectPrompt(origin);
  const terminal = TERMINAL_COMMANDS(origin);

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

  const copyTerminal = async () => {
    try {
      await navigator.clipboard.writeText(terminal);
      setCopiedTerminal(true);
      window.setTimeout(() => setCopiedTerminal(false), 2_000);
    } catch {
      // Clipboard unavailable; box stays selectable.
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
            active={method === 'blank'}
            icon={<PlusIcon className="size-3.5" />}
            label="Blank"
            onClick={() => setMethod('blank')}
          />
          <MethodTab
            active={method === 'ai'}
            icon={<DesktopIcon className="size-3.5" />}
            label="AI agent"
            onClick={() => setMethod('ai')}
          />
          <MethodTab
            active={method === 'zip'}
            icon={<UploadIcon className="size-3.5" />}
            label="ZIP"
            onClick={() => setMethod('zip')}
          />
          <MethodTab
            active={method === 'github'}
            icon={<GitHubLogoIcon className="size-3.5" />}
            label="GitHub"
            onClick={() => setMethod('github')}
          />
        </div>

        {method === 'blank' && canCreate ? (
          <form className="grid gap-3" onSubmit={(event) => void submitBlank(event)}>
            <label className="grid gap-1 text-xs">
              <span className="font-medium text-content-primary">Project name</span>
              <TextInput
                aria-label="Project name"
                placeholder="my-project"
                maxLength={80}
                value={name}
                disabled={creating}
                onChange={(event) => setName(event.target.value)}
                autoFocus
              />
            </label>
            <label className="grid gap-1 text-xs">
              <span className="font-medium text-content-primary">Short description (optional)</span>
              <textarea
                aria-label="Project description"
                rows={2}
                maxLength={DESCRIPTION_MAX}
                placeholder="What does this project do?"
                value={description}
                disabled={creating}
                onChange={(event) => setDescription(event.target.value)}
                className="w-full resize-y rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-2 text-sm text-content-primary placeholder:text-content-tertiary focus:border-(--cc-accent) focus:outline-hidden"
              />
            </label>
            <p className="text-xs text-content-secondary">
              Stored privately in your Cloudflare account until you share it or make it public. Push any code — and add{' '}
              <code className="font-mono">cloudflare.config.ts</code> whenever you want it shipped live.
            </p>
            {error ? (
              <p role="alert" className="text-xs text-content-error">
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
        ) : method === 'ai' ? (
          <div className="grid gap-4">
            <AntigravityWalkthrough
              prompt={prompt}
              promptLabel="AI prompt"
              promptStepTitle={
                task === 'personal' || task === 'existing'
                  ? 'Paste this prompt into your AI agent'
                  : 'Open your project folder and paste this prompt'
              }
              beforePrompt={
                <div role="group" aria-label="Prompt type" className="flex flex-wrap gap-1.5">
                  <TaskPill active={task === 'personal'} onClick={() => setTask('personal')}>
                    Build a personal project
                  </TaskPill>
                  <TaskPill active={task === 'save'} onClick={() => setTask('save')}>
                    Save code
                  </TaskPill>
                  <TaskPill active={task === 'ship'} onClick={() => setTask('ship')}>
                    Ship live to Cloudflare
                  </TaskPill>
                  <TaskPill active={task === 'existing'} onClick={() => setTask('existing')}>
                    Work on an existing project
                  </TaskPill>
                </div>
              }
              promptActions={
                !session ? (
                  <LinkButton to="/sign-in" variant="subtle" size="xs" onClick={onClose}>
                    Sign in first
                  </LinkButton>
                ) : !session.context ? (
                  <LinkButton to="/sign-in" variant="subtle" size="xs" onClick={onClose}>
                    Connect Cloudflare
                  </LinkButton>
                ) : null
              }
            />
            <details className="rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-3 py-2 text-xs">
              <summary className="cursor-pointer font-medium text-content-secondary">Terminal</summary>
              <div className="mt-2 grid gap-2">
                <pre className="overflow-x-auto rounded bg-bolt-elements-background-depth-2 p-2 font-mono text-[11px] leading-relaxed text-content-primary select-all">
                  <code>{terminal}</code>
                </pre>
                <div>
                  <Button
                    size="xs"
                    variant="subtle"
                    icon={copiedTerminal ? <CheckIcon /> : <CopyIcon />}
                    onClick={() => void copyTerminal()}
                  >
                    {copiedTerminal ? 'Copied' : 'Copy commands'}
                  </Button>
                </div>
              </div>
            </details>
          </div>
        ) : (
          <div className="grid gap-3">
            <p className="text-content-secondary">
              {session
                ? 'Connect your Cloudflare account to create a project, upload a ZIP, or import from GitHub.'
                : 'Sign in and connect your Cloudflare account to create a project, upload a ZIP, or import from GitHub.'}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="neutral" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <LinkButton to="/sign-in" variant="primary" size="sm" onClick={onClose}>
                {session ? 'Connect Cloudflare' : 'Sign in'}
              </LinkButton>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

function TaskPill({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={classNames(
        'rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors',
        active
          ? 'border-content-primary bg-content-primary text-bolt-elements-background-depth-1'
          : 'border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 text-content-secondary hover:text-content-primary',
      )}
    >
      {children}
    </button>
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
