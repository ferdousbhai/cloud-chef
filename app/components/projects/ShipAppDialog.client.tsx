import { lazy, Suspense, useState } from 'react';
import { CheckIcon, CopyIcon, GitHubLogoIcon, RocketIcon, UploadIcon } from '@radix-ui/react-icons';
import { Button } from '@ui/Button';
import { Modal } from '@ui/Modal';
import { LinkButton } from '~/components/ui/LinkButton';
import { authClient } from '~/lib/auth-client';
import { shipAppPrompt } from '~/lib/ai-prompts';
import { openProjectPage } from '~/lib/cloudflare/projects.client';
import { classNames } from '~/utils/classNames';

const UploadZipDialog = lazy(() =>
  import('./UploadZipDialog.client').then((module) => ({ default: module.UploadZipDialog })),
);
const ImportFromGitHubDialog = lazy(() =>
  import('./ImportFromGitHubDialog.client').then((module) => ({ default: module.ImportFromGitHubDialog })),
);

type ShipMethod = 'ai' | 'zip' | 'github';

const TERMINAL_COMMANDS = (origin: string) =>
  [`curl -fsSL ${origin}/install.sh | bash`, 'cloudchef auth login', 'cloudchef repo create my-app --push'].join('\n');

/**
 * Creator-first "Ship an app" sheet: leads with a 1-click prompt for Agy / Claude Code / Codex / Cursor, with direct
 * ZIP upload and GitHub import one click away and terminal commands tucked cleanly underneath.
 */
export function ShipAppDialog({ onClose }: { onClose: () => void }) {
  const { data: session } = authClient.useSession();
  const [method, setMethod] = useState<ShipMethod>('ai');
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [copiedTerminal, setCopiedTerminal] = useState(false);
  const origin = window.location.origin;
  const prompt = shipAppPrompt(origin);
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

  const copyText = async (text: string, onDone: (value: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(text);
      onDone(true);
      window.setTimeout(() => onDone(false), 2_000);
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
            icon={<RocketIcon className="size-3.5" />}
            label="Tell your AI"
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
          <div className="grid gap-3">
            <p className="text-content-secondary">
              Paste this into Agy, Claude Code, Codex, or Cursor inside your app’s folder.
            </p>
            <div className="rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-3">
              <p className="select-all text-xs leading-relaxed text-content-primary">{prompt}</p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                variant="primary"
                size="sm"
                icon={copiedPrompt ? <CheckIcon /> : <CopyIcon />}
                onClick={() => void copyText(prompt, setCopiedPrompt)}
              >
                {copiedPrompt ? 'Copied prompt' : 'Copy prompt for AI'}
              </Button>
              {!session ? (
                <LinkButton to="/sign-in" variant="subtle" size="xs" onClick={onClose}>
                  Sign in first
                </LinkButton>
              ) : !session.context ? (
                <LinkButton to="/sign-in" variant="subtle" size="xs" onClick={onClose}>
                  Connect Cloudflare
                </LinkButton>
              ) : null}
            </div>
            <p className="text-xs text-content-tertiary">
              Runs in your own Cloudflare account with HTTPS, automatic secret checks, and 1-click version rollback.
            </p>
            <details className="rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-3 py-2 text-xs">
              <summary className="cursor-pointer font-medium text-content-secondary">Prefer the terminal?</summary>
              <div className="mt-2 grid gap-2">
                <pre className="overflow-x-auto rounded bg-bolt-elements-background-depth-2 p-2 font-mono text-[11px] leading-relaxed text-content-primary select-all">
                  <code>{terminal}</code>
                </pre>
                <div>
                  <Button
                    size="xs"
                    variant="subtle"
                    icon={copiedTerminal ? <CheckIcon /> : <CopyIcon />}
                    onClick={() => void copyText(terminal, setCopiedTerminal)}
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
