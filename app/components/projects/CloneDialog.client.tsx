import { useState } from 'react';
import { CheckIcon, CopyIcon } from '@radix-ui/react-icons';
import { Button } from '@ui/Button';
import { Modal } from '@ui/Modal';
import { openProjectInAiPrompt } from '~/lib/ai-prompts';

/**
 * Creator-first "Open in AI" dialog: leads with a 1-click prompt to paste into Agy / Claude Code / Codex / Cursor,
 * with the `cloudchef` CLI and plain `git clone` commands cleanly available underneath.
 */
export function CloneDialog({
  projectId,
  name,
  fullName = null,
  onClose,
}: {
  projectId: string;
  name: string;
  fullName?: string | null;
  onClose: () => void;
}) {
  const origin = window.location.origin;
  const projectRef = fullName ?? projectId;
  const gitUrl = fullName ? `${origin}/${fullName}.git` : `${origin}/git/${projectId}.git`;
  const aiPrompt = openProjectInAiPrompt(projectRef, origin);

  return (
    <Modal onClose={onClose} title="Open in AI" description={name}>
      <div className="grid gap-4 text-sm">
        <div className="grid gap-2">
          <p className="font-medium text-content-primary">Paste into Agy, Claude Code, Codex, or Cursor</p>
          <CopyableCommand label="AI prompt" command={aiPrompt} primary />
        </div>
        <details className="rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-3 py-2.5">
          <summary className="cursor-pointer text-xs font-medium text-content-secondary">
            Or use the terminal (CLI / git)
          </summary>
          <div className="mt-3 grid gap-3 text-xs">
            <div className="grid gap-1.5">
              <p className="font-medium text-content-primary">With the cloudchef command</p>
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

/** A prompt or command to copy, with a one-click copy button. */
function CopyableCommand({ label, command, primary = false }: { label: string; command: string; primary?: boolean }) {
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
          className={
            primary
              ? 'min-w-0 flex-1 select-all rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-2.5 text-xs leading-relaxed text-content-primary wrap-anywhere'
              : 'min-w-0 flex-1 select-all rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-2 font-mono text-xs text-content-primary wrap-anywhere'
          }
          aria-label={label}
        >
          {command}
        </code>
        <Button
          size="xs"
          variant={primary ? 'primary' : 'neutral'}
          icon={copied ? <CheckIcon /> : <CopyIcon />}
          aria-label={`${copied ? 'Copied' : 'Copy'} the ${label.toLowerCase()}`}
          onClick={() => void copy()}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      {failed ? (
        <p role="alert" className="text-xs text-content-secondary">
          It could not be copied. Select it and copy it instead.
        </p>
      ) : null}
    </>
  );
}
