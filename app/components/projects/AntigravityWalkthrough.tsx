import { useState, type ReactNode } from 'react';
import { CheckIcon, CopyIcon, ExternalLinkIcon } from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { ANTIGRAVITY_DOWNLOAD_URL, buildPersonalProjectPrompt, saveProjectPrompt } from '~/lib/ai-prompts';
import { trackFunnelEvent } from '~/lib/funnel';
import { classNames } from '~/utils/classNames';
import { McpSetupCard } from './McpSetupCard';

/**
 * One-click prompt handoff for Antigravity, Claude Code, Codex, or any other AI coding agent, with an optional
 * 1-line terminal install command tucked quietly underneath.
 */
export function AntigravityWalkthrough({
  prompt,
  promptLabel = 'AI prompt',
  promptStepTitle = 'Paste into Gemini, Claude, or ChatGPT',
  beforePrompt,
  promptActions,
  hideConnectToggle = false,
}: {
  prompt: string;
  promptLabel?: string;
  promptStepTitle?: string;
  /** Optional intent switcher rendered directly above the prompt box. */
  beforePrompt?: ReactNode;
  /** Optional inline actions shown beside the Copy prompt button. */
  promptActions?: ReactNode;
  /** Hides the inline Connect your AI toggle when `McpSetupCard` is already visible alongside. */
  hideConnectToggle?: boolean;
}) {
  const [copiedPrompt, setCopiedPrompt] = useState<string | null>(null);
  const [setupPanel, setSetupPanel] = useState<'none' | 'mcp' | 'cli'>('none');
  const [copiedInstall, setCopiedInstall] = useState(false);
  const [failed, setFailed] = useState(false);
  const copied = copiedPrompt === prompt;
  const origin = 'window' in globalThis ? window.location.origin : 'https://ghostbuild.dev';
  const installCmd = `curl -fsSL ${origin}/install.sh | bash && ghostbuild auth login`;

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      trackFunnelEvent('prompt_copy', promptLabel.toLowerCase());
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
      setFailed(false);
      setCopiedInstall(true);
      window.setTimeout(() => setCopiedInstall(false), 2_000);
    } catch {
      setFailed(true);
    }
  };

  return (
    <div className="grid gap-3 text-sm">
      {beforePrompt}
      <div className="grid gap-2">
        <p className="text-xs font-medium text-content-secondary">{promptStepTitle}</p>
        <code
          aria-label={promptLabel}
          className="block select-all rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-3 text-xs leading-relaxed text-content-primary wrap-anywhere"
        >
          {prompt}
        </code>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            icon={copied ? <CheckIcon /> : <CopyIcon />}
            aria-label={`${copied ? 'Copied' : 'Copy'} the ${promptLabel.toLowerCase()}`}
            onClick={() => void copyPrompt()}
          >
            {copied ? 'Copied' : 'Copy prompt'}
          </Button>
          {hideConnectToggle ? null : (
            <Button
              size="sm"
              variant="neutral"
              aria-expanded={setupPanel === 'mcp'}
              onClick={() => {
                setSetupPanel((current) => {
                  const next = current === 'mcp' ? 'none' : 'mcp';
                  if (next === 'mcp') {
                    trackFunnelEvent('connect_ai_open', 'walkthrough');
                  }
                  return next;
                });
              }}
            >
              {setupPanel === 'mcp' ? 'Hide setup' : 'Connect your AI app'}
            </Button>
          )}
          {promptActions}
        </div>
        {failed ? (
          <p role="alert" className="text-xs text-content-secondary">
            Could not copy to clipboard.
          </p>
        ) : null}
      </div>

      {setupPanel === 'mcp' ? <McpSetupCard origin={origin} /> : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-content-tertiary">
        <button
          type="button"
          className="text-content-secondary hover:text-content-primary hover:underline"
          aria-expanded={setupPanel === 'cli'}
          onClick={() => setSetupPanel((current) => (current === 'cli' ? 'none' : 'cli'))}
        >
          {setupPanel === 'cli' ? 'Hide developer setup' : 'For developers: terminal install'}
        </button>
      </div>

      {setupPanel === 'cli' ? (
        <div className="grid gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <code
              aria-label="CLI install command"
              className="min-w-0 flex-1 select-all rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-2 font-mono text-xs text-content-primary wrap-anywhere"
            >
              {installCmd}
            </code>
            <Button
              size="xs"
              variant="neutral"
              icon={copiedInstall ? <CheckIcon /> : <CopyIcon />}
              aria-label={copiedInstall ? 'Copied the install command' : 'Copy the install command'}
              onClick={() => void copyInstall()}
            >
              {copiedInstall ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <a
            href={ANTIGRAVITY_DOWNLOAD_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex w-fit items-center gap-1 text-xs text-content-secondary no-underline hover:text-content-primary hover:underline"
          >
            Download Antigravity
            <ExternalLinkIcon className="size-3" aria-hidden />
          </a>
        </div>
      ) : null}
    </div>
  );
}

/** Shared 2-intent ("Build something new" / "Save a local folder") AI prompt handoff used on `/` and in New project. */
export function StartWithAiPrompt({
  promptActions,
  hideConnectToggle = false,
}: {
  promptActions?: ReactNode;
  hideConnectToggle?: boolean;
}) {
  const [mode, setMode] = useState<'personal' | 'save'>('personal');
  const origin = 'window' in globalThis ? window.location.origin : 'https://ghostbuild.dev';
  const prompt = mode === 'personal' ? buildPersonalProjectPrompt(origin) : saveProjectPrompt(origin);

  return (
    <AntigravityWalkthrough
      prompt={prompt}
      promptLabel="AI prompt"
      promptStepTitle={
        mode === 'personal' ? 'Paste into Gemini, Claude, or ChatGPT' : 'Open your folder in your AI app and paste'
      }
      hideConnectToggle={hideConnectToggle}
      beforePrompt={
        <div role="group" aria-label="What are you starting?" className="flex flex-wrap gap-1.5">
          {(
            [
              ['personal', 'Make something new'],
              ['save', 'Put a folder online'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={mode === key}
              onClick={() => setMode(key)}
              className={classNames(
                'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                mode === key
                  ? 'border-content-primary bg-content-primary text-bolt-elements-background-depth-1'
                  : 'border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 text-content-secondary hover:text-content-primary',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      }
      promptActions={promptActions}
    />
  );
}
