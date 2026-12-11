import { useState } from 'react';
import { CheckIcon, CopyIcon } from '@radix-ui/react-icons';
import { Button } from '@ui/Button';
import { Modal } from '@ui/Modal';

/**
 * How to clone a project: through CloudChef's own git address, which checks the person's access on every request,
 * with the `cloudchef` command or plain git. `fullName` (`owner/name`) names it when it has one; its id otherwise.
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
  const gitUrl = fullName ? `${origin}/${fullName}.git` : `${origin}/git/${projectId}.git`;

  return (
    <Modal onClose={onClose} title="Clone" description={name}>
      <div className="grid gap-4 text-sm">
        <p className="text-content-secondary">Get the code, with its whole history, on your own computer.</p>
        <div className="grid gap-2">
          <p className="font-medium text-content-primary">With the cloudchef command</p>
          <CopyableCommand label="cloudchef command" command={`cloudchef repo clone ${fullName ?? projectId}`} />
          <p className="text-content-secondary">
            Install it once with <code className="font-mono text-xs">curl -fsSL {origin}/install.sh | bash</code>, then
            sign in with <code className="font-mono text-xs">cloudchef auth login</code>.
          </p>
        </div>
        <div className="grid gap-2 border-t border-bolt-elements-borderColor pt-3">
          <p className="font-medium text-content-primary">With git</p>
          <CopyableCommand label="git command" command={`git clone ${gitUrl}`} />
          <p className="text-content-secondary">
            When git asks for a password, use a command-line token from{' '}
            <a className="underline" href="/settings#command-line">
              Settings
            </a>
            . If you can edit the project, pushing main publishes it.
          </p>
        </div>
      </div>
    </Modal>
  );
}

/** A command to run, with a button that copies it. */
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
          It could not be copied. Select it and copy it instead.
        </p>
      ) : null}
    </>
  );
}
