import { useState, type ReactNode } from 'react';
import { CheckIcon, CopyIcon, DownloadIcon, ExternalLinkIcon } from '~/components/ui/inline-icons';
import { Button, buttonClassNames } from '@ui/Button';
import { ANTIGRAVITY_DOWNLOAD_URL, ANTIGRAVITY_EFFORT, ANTIGRAVITY_MODEL } from '~/lib/ai-prompts';

/**
 * Three-step walkthrough for working on any CloudChef project in the Google Antigravity desktop app:
 * 1. Download and open the Antigravity desktop app.
 * 2. Pick Gemini 4 Neon with Extra (XHigh) in the model selector under the prompt box.
 * 3. Copy and paste the tailored example prompt.
 */
export function AntigravityWalkthrough({
  prompt,
  promptLabel = 'AI prompt',
  promptStepTitle = 'Paste this example prompt',
  beforePrompt,
  promptActions,
}: {
  prompt: string;
  promptLabel?: string;
  promptStepTitle?: string;
  /** Optional content rendered inside step 3 directly above the prompt box (e.g., mode switcher). */
  beforePrompt?: ReactNode;
  /** Optional inline actions shown beside the Copy prompt button (e.g., Sign in, Browse code). */
  promptActions?: ReactNode;
}) {
  const [copiedPrompt, setCopiedPrompt] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const copied = copiedPrompt === prompt;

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

  return (
    <ol className="grid gap-4 text-sm" aria-label="Antigravity setup steps">
      <WalkthroughStep number={1} title="Download the Antigravity desktop app">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-content-secondary">macOS, Windows, and Linux — open it and sign in with Google.</p>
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

      <WalkthroughStep number={2} title={`Select ${ANTIGRAVITY_MODEL} + XHigh`}>
        <p className="text-xs leading-relaxed text-content-secondary">
          In the model picker under the prompt box, choose <SelectionPill>{ANTIGRAVITY_MODEL}</SelectionPill> and set
          thinking to <SelectionPill>{ANTIGRAVITY_EFFORT}</SelectionPill>.
        </p>
      </WalkthroughStep>

      <WalkthroughStep number={3} title={promptStepTitle}>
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

function SelectionPill({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-1.5 py-0.5 font-medium text-content-primary">
      {children}
    </span>
  );
}
