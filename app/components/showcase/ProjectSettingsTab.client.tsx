import { lazy, Suspense, useState, type FormEvent } from 'react';
import { GlobeIcon, LockClosedIcon, PersonIcon, TrashIcon } from '@radix-ui/react-icons';
import { Button } from '@ui/Button';
import { TextInput } from '@ui/TextInput';
import {
  deleteProject,
  loadDeletionPreview,
  renameProject,
  setProjectVisibility,
  type ProjectVisibility,
} from '~/lib/cloudflare/org-projects.client';
import { messageOf } from '~/lib/json-request';
import { lazyToast } from '~/lib/lazy-toast';

const ShareProjectDialog = lazy(() =>
  import('~/components/projects/ShareProjectDialog.client').then((module) => ({ default: module.ShareProjectDialog })),
);
const DeleteProjectDialog = lazy(() =>
  import('~/components/projects/DeleteProjectDialog.client').then((module) => ({
    default: module.DeleteProjectDialog,
  })),
);

/**
 * Settings tab for a project owner or space admin: rename address slug, toggle public/private visibility,
 * manage collaborator sharing, and delete the project.
 */
export function ProjectSettingsTab({
  projectId,
  projectName,
  owner,
  slug,
  isPublic,
  onVisibilityChanged,
}: {
  projectId: string;
  projectName: string;
  owner: string;
  slug: string;
  isPublic: boolean;
  onVisibilityChanged: (next: ProjectVisibility) => void;
}) {
  const [nextSlug, setNextSlug] = useState(slug);
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [visibilityBusy, setVisibilityBusy] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [showDelete, setShowDelete] = useState(false);

  const submitRename = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = nextSlug.trim().toLowerCase();
    if (!cleaned || cleaned === slug) {
      return;
    }
    setRenaming(true);
    setRenameError(null);
    try {
      const renamed = await renameProject(projectId, cleaned);
      lazyToast.success(`Renamed to ${renamed.fullName}.`);
      window.location.assign(`/${renamed.fullName}?tab=settings`);
    } catch (cause) {
      setRenameError(messageOf(cause, 'The project could not be renamed.'));
      setRenaming(false);
    }
  };

  const toggleVisibility = async (target: ProjectVisibility) => {
    if ((target === 'public') === isPublic || visibilityBusy) {
      return;
    }
    setVisibilityBusy(true);
    try {
      const saved = await setProjectVisibility(projectId, target);
      onVisibilityChanged(saved);
      lazyToast.success(saved === 'public' ? 'Project is now public.' : 'Project is now private.');
    } catch (cause) {
      lazyToast.error(messageOf(cause, 'Visibility could not be updated.'));
    } finally {
      setVisibilityBusy(false);
    }
  };

  return (
    <div className="grid gap-4 max-w-2xl">
      <section className="showcase-card grid gap-3 p-5">
        <h2 className="text-sm font-semibold text-content-primary">Address</h2>
        <form className="grid gap-3" onSubmit={(event) => void submitRename(event)}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-content-secondary">{owner}/</span>
            <TextInput
              aria-label="Project slug"
              value={nextSlug}
              disabled={renaming}
              spellCheck={false}
              autoComplete="off"
              className="max-w-xs font-mono text-xs"
              onChange={(event) => setNextSlug(event.target.value)}
            />
            <Button
              type="submit"
              size="xs"
              variant="neutral"
              disabled={renaming || nextSlug.trim().toLowerCase() === slug || !nextSlug.trim()}
              loading={renaming}
            >
              Rename
            </Button>
          </div>
          {renameError ? (
            <p role="alert" className="text-xs text-bolt-elements-icon-error">
              {renameError}
            </p>
          ) : null}
        </form>
      </section>

      <section className="showcase-card grid gap-3 p-5">
        <h2 className="text-sm font-semibold text-content-primary">Visibility</h2>
        <div className="flex flex-wrap gap-2">
          <Button
            size="xs"
            variant={isPublic ? 'primary' : 'neutral'}
            icon={<GlobeIcon />}
            disabled={visibilityBusy}
            onClick={() => void toggleVisibility('public')}
          >
            Public
          </Button>
          <Button
            size="xs"
            variant={!isPublic ? 'primary' : 'neutral'}
            icon={<LockClosedIcon />}
            disabled={visibilityBusy}
            onClick={() => void toggleVisibility('private')}
          >
            Private
          </Button>
        </div>
        <p className="text-xs text-content-secondary">
          {isPublic
            ? 'Anyone can view this project on Explore, inspect its code, and fork it into their own Cloudflare account.'
            : 'Only you and people you share this project with can view it.'}
        </p>
      </section>

      <section className="showcase-card flex flex-wrap items-center justify-between gap-3 p-5">
        <div className="grid gap-0.5">
          <h2 className="text-sm font-semibold text-content-primary">Sharing</h2>
          <p className="text-xs text-content-secondary">Give collaborators view or edit access to this project.</p>
        </div>
        <Button size="xs" variant="neutral" icon={<PersonIcon />} onClick={() => setShowShare(true)}>
          Manage access
        </Button>
      </section>

      <section className="showcase-card flex flex-wrap items-center justify-between gap-3 border-red-500/30 p-5">
        <div className="grid gap-0.5">
          <h2 className="text-sm font-semibold text-content-error">Delete project</h2>
          <p className="text-xs text-content-secondary">
            Removes its repository, Worker, and exclusive resources from the Cloudflare account.
          </p>
        </div>
        <Button size="xs" variant="danger" icon={<TrashIcon />} onClick={() => setShowDelete(true)}>
          Delete
        </Button>
      </section>

      {showShare ? (
        <Suspense fallback={null}>
          <ShareProjectDialog project={{ id: projectId, name: projectName }} onClose={() => setShowShare(false)} />
        </Suspense>
      ) : null}
      {showDelete ? (
        <Suspense fallback={null}>
          <DeleteProjectDialog
            name={projectName}
            preview={() => loadDeletionPreview(projectId)}
            onDelete={() => deleteProject(projectId, projectName)}
            onDeleted={() => window.location.assign('/')}
            onClose={() => setShowDelete(false)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
