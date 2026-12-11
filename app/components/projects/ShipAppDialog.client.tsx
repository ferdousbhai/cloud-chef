import { lazy, Suspense, useState } from 'react';
import { CheckIcon, CopyIcon, DesktopIcon, GitHubLogoIcon, UploadIcon } from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { Modal } from '@ui/Modal';
import { LinkButton } from '~/components/ui/LinkButton';
import { authClient } from '~/lib/auth-client';
import { shipAppPrompt, workOnAnyProjectPrompt } from '~/lib/ai-prompts';
import { openProjectPage } from '~/lib/cloudflare/projects.client';
import { classNames } from '~/utils/classNames';
import { AntigravityWalkthrough } from './AntigravityWalkthrough';

const UploadZipDialog = lazy(() =>
  import('./UploadZipDialog.client').then((module) => ({ default: module.UploadZipDialog })),
);
const ImportFromGitHubDialog = lazy(() =>
  import('./ImportFromGitHubDialog.client').then((module) => ({ default: module.ImportFromGitHubDialog })),
);

type ShipMethod = 'ai' | 'zip' | 'github';
type PromptTask = 'ship' | 'existing';

const TERMINAL_COMMANDS = (origin: string) =>
  [`curl -fsSL ${origin}/install.sh | bash`, 'cloudchef auth login', 'cloudchef repo create my-app --push'].join('\n');

/**
 * Creator-first "Ship an app" sheet: leads with the Antigravity desktop walkthrough (download, Gemini 4 Neon + XHigh,
 * example prompt), with direct ZIP upload and GitHub import one click away and terminal commands tucked underneath.
 */
export function ShipAppDialog({ onClose }: { onClose: () => void }) {
  const { data: session } = authClient.useSession();
  const [method, setMethod] = useState<ShipMethod>('ai');
  const [task, setTask] = useState<PromptTask>('ship');
  const [copiedTerminal, setCopiedTerminal] = useState(false);
  const origin = window.location.origin;
  const prompt = task === 'ship' ? shipAppPrompt(origin) : workOnAnyProjectPrompt(origin);
  const terminal = TERMINAL_COMMANDS(origin);
  const canUpload = Boolean(session?.context && session.context.role === 'admin');

  if (method === 'zip' && canUpload) {
    return (
      <Suspense fallback={null}>
        <UploadZipDialog onOpenProject={openProjectPage} onClose={onClose} />
      </Suspense>
    );
  }
  if (method === 'github' && canUpload) {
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
    <Modal onClose={onClose} title="Ship an app">
      <div className="grid gap-4 text-sm">
        <div
          role="tablist"
          aria-label="How to ship"
          className="grid grid-cols-3 gap-1.5 rounded-lg bg-bolt-elements-background-depth-2 p-1"
        >
          <MethodTab
            active={method === 'ai'}
            icon={<DesktopIcon className="size-3.5" />}
            label="Antigravity"
            onClick={() => setMethod('ai')}
          />
          <MethodTab
            active={method === 'zip'}
            icon={<UploadIcon className="size-3.5" />}
            label="Upload ZIP"
            onClick={() => setMethod('zip')}
          />
          <MethodTab
            active={method === 'github'}
            icon={<GitHubLogoIcon className="size-3.5" />}
            label="GitHub"
            onClick={() => setMethod('github')}
          />
        </div>

        {method === 'ai' ? (
          <div className="grid gap-4">
            <AntigravityWalkthrough
              prompt={prompt}
              promptLabel="AI prompt"
              promptStepTitle={
                task === 'ship' ? 'Open your app folder and paste this prompt' : 'Paste this example prompt'
              }
              beforePrompt={
                <div role="group" aria-label="Example prompt type" className="flex flex-wrap gap-1.5">
                  <TaskPill active={task === 'ship'} onClick={() => setTask('ship')}>
                    Ship a new app
                  </TaskPill>
                  <TaskPill active={task === 'existing'} onClick={() => setTask('existing')}>
                    Work on a CloudChef project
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
                ? 'Connect your Cloudflare account to upload a ZIP or import a repository from GitHub.'
                : 'Sign in and connect your Cloudflare account to upload a ZIP or import from GitHub.'}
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
