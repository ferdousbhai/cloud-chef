import { useState, type ReactNode } from 'react';
import { CheckIcon, CopyIcon, DownloadIcon, ExternalLinkIcon } from '~/components/ui/inline-icons';
import { Button, buttonClassNames } from '@ui/Button';
import { ANTIGRAVITY_DOWNLOAD_URL } from '~/lib/ai-prompts';
import { classNames } from '~/utils/classNames';

type Harness = 'antigravity' | 'other';

/**
 * Harness-agnostic walkthrough for working on any CloudChef project with Antigravity desktop app or any other AI
 * coding agent (Claude Code, Codex, OpenCode, Cursor, etc.) via the built-in `cloudchef` skill and CLI.
 */
export function AntigravityWalkthrough({
  prompt,
  promptLabel = 'AI prompt',
  promptStepTitle = 'Paste this prompt into your AI agent',
  beforePrompt,
  promptActions,
}: {
  prompt: string;
  promptLabel?: string;
  promptStepTitle?: string;
  /** Optional content rendered directly above the prompt box (e.g., mode switcher). */
  beforePrompt?: ReactNode;
  /** Optional inline actions shown beside the Copy prompt button. */
  promptActions?: ReactNode;
}) {
  const [harness, setHarness] = useState<Harness>('antigravity');
  const [copiedPrompt, setCopiedPrompt] = useState<string | null>(null);
  const [copiedInstall, setCopiedInstall] = useState(false);
  const [failed, setFailed] = useState(false);
  const copied = copiedPrompt === prompt;
  const origin = 'window' in globalThis ? window.location.origin : 'https://cloudchef.build';
  const installCmd = `curl -fsSL ${origin}/install.sh | bash`;

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setFailed(false);
      setCopiedPrompt(prompt);
      window.setTimeout(() => setCopiedPrompt((current) => (current === prompt ? null : current)), 2_000);
    } catch {
      setFailed(true);
    }
  };

  const copyInstall = async () => {
    try {
      await navigator.clipboard.writeText(installCmd);
      setCopiedInstall(true);
      window.setTimeout(() => setCopiedInstall(false), 2_000);
    } catch {
      setFailed(true);
    }
  };

  return (
    <div className="grid gap-4 text-sm">
      <div
        role="group"
        aria-label="Choose your AI agent"
        className="inline-flex w-fit rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-0.5 text-xs"
      >
        <button
          type="button"
          aria-pressed={harness === 'antigravity'}
          onClick={() => setHarness('antigravity')}
          className={classNames(
            'rounded px-2.5 py-1 font-medium transition-colors',
            harness === 'antigravity'
              ? 'bg-bolt-elements-background-depth-1 text-content-primary shadow-xs'
              : 'text-content-secondary hover:text-content-primary',
          )}
        >
          Antigravity
        </button>
        <button
          type="button"
          aria-pressed={harness === 'other'}
          onClick={() => setHarness('other')}
          className={classNames(
            'rounded px-2.5 py-1 font-medium transition-colors',
            harness === 'other'
              ? 'bg-bolt-elements-background-depth-1 text-content-primary shadow-xs'
              : 'text-content-secondary hover:text-content-primary',
          )}
        >
          Claude Code / Codex / Other agents
        </button>
      </div>

      <ol className="grid gap-4" aria-label="Agent setup steps">
        {harness === 'antigravity' ? (
          <WalkthroughStep number={1} title="Open the Antigravity desktop app">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-content-secondary">
                macOS, Windows, and Linux — open a folder or start a chat.
              </p>
              <a
                href={ANTIGRAVITY_DOWNLOAD_URL}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonClassNames({ variant: 'neutral', size: 'xs' })}
              >
                <DownloadIcon aria-hidden />
                Download Antigravity
                <ExternalLinkIcon className="size-3" aria-hidden />
              </a>
            </div>
          </WalkthroughStep>
        ) : (
          <WalkthroughStep number={1} title="Install the cloudchef skill & CLI once">
            <p className="text-xs text-content-secondary">
              Installs the <code className="font-mono">cloudchef</code> CLI and its agent skill (
              <code className="font-mono">SKILL.md</code>) for Antigravity, Claude Code, Codex, OpenCode, and other
              harnesses.
            </p>
            <div className="flex min-w-0 items-center gap-2">
              <code className="min-w-0 flex-1 select-all rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-2 font-mono text-xs text-content-primary wrap-anywhere">
                {installCmd}
              </code>
              <Button
                size="xs"
                variant="neutral"
                icon={copiedInstall ? <CheckIcon /> : <CopyIcon />}
                onClick={() => void copyInstall()}
              >
                {copiedInstall ? 'Copied' : 'Copy'}
              </Button>
            </div>
          </WalkthroughStep>
        )}

        <WalkthroughStep number={2} title={promptStepTitle}>
          <div className="grid gap-2">
            {beforePrompt}
            <code
              aria-label={promptLabel}
              className="block select-all rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-2.5 text-xs leading-relaxed text-content-primary wrap-anywhere"
            >
              {prompt}
            </code>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="xs"
                variant="primary"
                icon={copied ? <CheckIcon /> : <CopyIcon />}
                aria-label={`${copied ? 'Copied' : 'Copy'} the ${promptLabel.toLowerCase()}`}
                onClick={() => void copyPrompt()}
              >
                {copied ? 'Copied' : 'Copy prompt'}
              </Button>
              {promptActions}
            </div>
            {failed ? (
              <p role="alert" className="text-xs text-content-secondary">
                Could not copy to clipboard.
              </p>
            ) : null}
          </div>
        </WalkthroughStep>
      </ol>
    </div>
  );
}

function WalkthroughStep({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-2.5">
      <span
        aria-hidden
        className="mt-0.5 inline-flex size-6 items-center justify-center rounded-full border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-xs font-semibold text-content-primary"
      >
        {number}
      </span>
      <div className="grid min-w-0 gap-1.5">
        <p className="font-medium text-content-primary">{title}</p>
        {children}
      </div>
    </li>
  );
}
