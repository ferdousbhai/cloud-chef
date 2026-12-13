import { useState, type FormEvent } from 'react';
import { Button } from '@ui/Button';
import { Modal } from '@ui/Modal';
import { Spinner } from '@ui/Spinner';
import { TextInput } from '@ui/TextInput';
import { copyProject } from '~/lib/cloudflare/org-projects.client';
import { messageOf } from '~/lib/json-request';

/**
 * Remixes a project, with its full git history, into the signed-in user's own CloudChef space and opens it.
 */
export function CopyProjectDialog({
  project,
  onOpenProject,
  onClose,
}: {
  project: { id: string; name: string };
  /** Opens the new remix's project page (`/<owner>/<slug>`), or home if unnamed. */
  onOpenProject: (fullName: string | null) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(project.name);
  const [copying, setCopying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = name.trim() || project.name;
    setError(null);
    setCopying(true);
    try {
      const copy = await copyProject(project.id, cleaned);
      onOpenProject(copy.fullName);
    } catch (cause) {
      setError(messageOf(cause, 'The remix could not be created. Try again.'));
      setCopying(false);
    }
  };

  if (copying) {
    return (
      <Modal title={`Remixing ${name.trim() || project.name}…`}>
        <div className="flex items-center gap-2.5 py-2 text-sm text-content-secondary">
          <Spinner />
          <span>Creating your own copy with full history…</span>
        </div>
      </Modal>
    );
  }

  return (
    <Modal onClose={onClose} title={`Remix ${project.name}`}>
      <form className="grid gap-3 text-sm" onSubmit={(event) => void submit(event)}>
        <p className="text-content-secondary">
          Make your own copy of this project. Your changes stay separate from the original.
        </p>
        <label className="grid gap-1">
          <span className="text-xs font-medium text-content-secondary">Project name</span>
          <TextInput required autoFocus maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        {error ? (
          <p role="alert" className="text-xs text-bolt-elements-icon-error">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="neutral" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="sm" disabled={!name.trim()}>
            Remix project
          </Button>
        </div>
      </form>
    </Modal>
  );
}
