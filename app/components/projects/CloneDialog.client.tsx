import { useState } from 'react';
import { CheckIcon, CopyIcon } from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { Modal } from '@ui/Modal';
import { openProjectInAiPrompt, remixProjectInAiPrompt } from '~/lib/ai-prompts';
import { AntigravityWalkthrough } from './AntigravityWalkthrough';

/**
 * Antigravity desktop walkthrough modal for any CloudChef project: walks through downloading Antigravity,
 * selecting Gemini 4 Neon with Extra (XHigh), and pasting a ready-to-use prompt — with CLI and plain `git clone`
 * commands tucked underneath.
 */
export function CloneDialog({
  projectId,
  name,
  fullName = null,
  canEdit = true,
  onClose,
}: {
  projectId: string;
  name: string;
  fullName?: string | null;
  canEdit?: boolean;
  onClose: () => void;
}) {
  const origin = window.location.origin;
  const projectRef = fullName ?? projectId;
  const gitUrl = fullName ? `${origin}/${fullName}.git` : `${origin}/git/${projectId}.git`;
  const aiPrompt = canEdit ? openProjectInAiPrompt(projectRef, origin) : remixProjectInAiPrompt(projectRef, origin);

  return (
    <Modal onClose={onClose} title="Work in Antigravity" description={name}>
      <div className="grid gap-4 text-sm">
        <AntigravityWalkthrough prompt={aiPrompt} promptLabel="AI prompt" />
        <details className="rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-3 py-2.5">
          <summary className="cursor-pointer text-xs font-medium text-content-secondary">
            Or use the terminal (CLI / git)
          </summary>
          <div className="mt-3 grid gap-3 text-xs">
            <div className="grid gap-1.5">
              <p className="font-medium text-content-primary">With the cloudchef command</p>
              {!canEdit ? (
                <CopyableCommand label="cloudchef fork command" command={`cloudchef repo fork ${projectRef} --clone`} />
              ) : null}
              <CopyableCommand label="cloudchef command" command={`cloudchef repo clone ${projectRef}`} />
              <p className="text-content-secondary">
                Install once: <code className="font-mono">curl -fsSL {origin}/install.sh | bash</code>, then{' '}
                <code className="font-mono">cloudchef auth login</code>.
              </p>
            </div>
            <div className="grid gap-1.5 border-t border-bolt-elements-borderColor pt-3">
              <p className="font-medium text-content-primary">With git</p>
              <CopyableCommand label="git command" command={`git clone ${gitUrl}`} />
              <p className="text-content-secondary">
                Use a command-line token from{' '}
                <a className="underline" href="/settings#command-line">
                  Settings
                </a>{' '}
                when git asks for a password. Pushing main publishes live.
              </p>
            </div>
          </div>
        </details>
      </div>
    </Modal>
  );
}

/** A terminal command to copy, with a one-click copy button. */
function CopyableCommand({ label, command }: { label: string; command: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setFailed(false);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      setFailed(true);
    }
  };
  return (
    <>
      <div className="flex min-w-0 items-start gap-2">
        <code
          className="min-w-0 flex-1 select-all rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-2 font-mono text-xs text-content-primary wrap-anywhere"
          aria-label={label}
        >
          {command}
        </code>
        <Button
          size="xs"
          variant="neutral"
          icon={copied ? <CheckIcon /> : <CopyIcon />}
          aria-label={`${copied ? 'Copied' : 'Copy'} the ${label.toLowerCase()}`}
          onClick={() => void copy()}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      {failed ? (
        <p role="alert" className="text-xs text-content-secondary">
          Could not copy to clipboard.
        </p>
      ) : null}
    </>
  );
}
