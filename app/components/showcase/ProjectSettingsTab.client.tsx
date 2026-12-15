import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  CheckIcon,
  CopyIcon,
  DrawingPinFilledIcon,
  ExternalLinkIcon,
  GlobeIcon,
  ImageIcon,
  LockClosedIcon,
  PersonIcon,
  ReloadIcon,
  TrashIcon,
} from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { Spinner } from '@ui/Spinner';
import { TextInput } from '@ui/TextInput';
import { ProjectPreviewTile } from '~/components/showcase/ProjectPreview';
import { fixSecretLeakPrompt } from '~/lib/ai-prompts';
import {
  deleteProject,
  loadDeletionPreview,
  renameProject,
  setProjectVisibility,
  VisibilityBlockedError,
  type ProjectVisibility,
} from '~/lib/cloudflare/org-projects.client';
import type { SecretFinding } from '~/lib/safety';
import {
  addProjectDomain,
  captureProjectCover,
  deleteProjectDomain,
  deleteProjectSecret,
  loadProjectDomains,
  loadProjectSecrets,
  setProjectDescription,
  setProjectPinned,
  setProjectSecret,
  uploadProjectCoverImage,
  type ProjectDomainsResponse,
  type ProjectSecretsResponse,
} from '~/lib/cloudflare/projects.client';
import { messageOf } from '~/lib/json-request';
import { lazyToast } from '~/lib/lazy-toast';
import { DESCRIPTION_MAX } from '~/lib/showcase';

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
 * manage Worker secrets and custom domains in the owner's Cloudflare account, share access, and delete.
 */
export function ProjectSettingsTab({
  projectId,
  projectName,
  description = null,
  owner,
  slug,
  siteUrl = null,
  siteFrameable = null,
  coverUrl = null,
  pinned = false,
  isPublic,
  onDescriptionChanged,
  onCoverChanged,
  onPinnedChanged,
  onVisibilityChanged,
}: {
  projectId: string;
  projectName: string;
  description?: string | null;
  owner: string;
  slug: string;
  siteUrl?: string | null;
  siteFrameable?: boolean | null;
  coverUrl?: string | null;
  pinned?: boolean;
  isPublic: boolean;
  onDescriptionChanged?: (next: string | null) => void;
  onCoverChanged?: (next: string | null) => void;
  onPinnedChanged?: (next: boolean) => void;
  onVisibilityChanged: (next: ProjectVisibility) => void;
}) {
  const [nextDescription, setNextDescription] = useState(description ?? '');
  const [savingDescription, setSavingDescription] = useState(false);
  const [descriptionError, setDescriptionError] = useState<string | null>(null);
  const [capturingCover, setCapturingCover] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const [nextSlug, setNextSlug] = useState(slug);
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [visibilityBusy, setVisibilityBusy] = useState(false);
  const [visibilityBlock, setVisibilityBlock] = useState<{ message: string; findings: SecretFinding[] } | null>(null);
  const [showAllVisibilityFindings, setShowAllVisibilityFindings] = useState(false);
  const [copiedSecretFix, setCopiedSecretFix] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const projectRef = owner && slug ? `${owner}/${slug}` : projectId;

  const submitDescription = async (event: FormEvent) => {
    event.preventDefault();
    setSavingDescription(true);
    setDescriptionError(null);
    try {
      const saved = await setProjectDescription(projectId, nextDescription);
      onDescriptionChanged?.(saved);
      lazyToast.success('Description saved.');
    } catch (cause) {
      setDescriptionError(messageOf(cause, 'The description could not be saved.'));
    } finally {
      setSavingDescription(false);
    }
  };

  const refreshLiveCover = async () => {
    if (!siteUrl || capturingCover) {
      return;
    }
    setCapturingCover(true);
    try {
      const nextUrl = await captureProjectCover(projectId);
      onCoverChanged?.(nextUrl);
      lazyToast.success('Cover screenshot updated.');
    } catch (cause) {
      lazyToast.error(messageOf(cause, 'Could not capture a live screenshot right now.'));
    } finally {
      setCapturingCover(false);
    }
  };

  const handleCoverFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    setUploadingCover(true);
    try {
      const nextUrl = await uploadProjectCoverImage(projectId, file);
      onCoverChanged?.(nextUrl);
      lazyToast.success('Cover image uploaded.');
    } catch (cause) {
      lazyToast.error(messageOf(cause, 'Could not upload that cover image.'));
    } finally {
      setUploadingCover(false);
    }
  };

  const togglePin = async () => {
    if (pinBusy) {
      return;
    }
    setPinBusy(true);
    try {
      const saved = await setProjectPinned(projectId, !pinned);
      onPinnedChanged?.(saved);
      lazyToast.success(saved ? 'Pinned to top of your profile.' : 'Unpinned from profile.');
    } catch (cause) {
      lazyToast.error(messageOf(cause, 'Could not update pin status.'));
    } finally {
      setPinBusy(false);
    }
  };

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
      setRenameError(messageOf(cause, 'The app could not be renamed.'));
      setRenaming(false);
    }
  };

  const toggleVisibility = async (target: ProjectVisibility) => {
    if ((target === 'public') === isPublic || visibilityBusy) {
      return;
    }
    setVisibilityBusy(true);
    setVisibilityBlock(null);
    setShowAllVisibilityFindings(false);
    try {
      const saved = await setProjectVisibility(projectId, target);
      onVisibilityChanged(saved);
      lazyToast.success(saved === 'public' ? 'App is now public.' : 'App is now private.');
    } catch (cause) {
      if (cause instanceof VisibilityBlockedError) {
        setVisibilityBlock({ message: cause.message, findings: cause.findings });
      } else {
        lazyToast.error(messageOf(cause, 'Visibility could not be updated.'));
      }
    } finally {
      setVisibilityBusy(false);
    }
  };

  const copySecretFixPrompt = async () => {
    if (!visibilityBlock) {
      return;
    }
    try {
      await navigator.clipboard.writeText(
        fixSecretLeakPrompt({
          projectRef,
          findings: visibilityBlock.findings,
          origin: window.location.origin,
        }),
      );
      setCopiedSecretFix(true);
      lazyToast.success('Copied fix prompt for your AI.');
      window.setTimeout(() => setCopiedSecretFix(false), 2_000);
    } catch {
      lazyToast.error('Could not copy to clipboard.');
    }
  };

  return (
    <div className="grid max-w-2xl gap-4">
      <section className="showcase-card grid gap-3 p-5">
        <h2 className="text-sm font-semibold text-content-primary">Description</h2>
        <form className="grid gap-2.5" onSubmit={(event) => void submitDescription(event)}>
          <textarea
            aria-label="Project description"
            rows={2}
            maxLength={DESCRIPTION_MAX}
            placeholder="One short line explaining what this project does"
            value={nextDescription}
            disabled={savingDescription}
            onChange={(event) => setNextDescription(event.target.value)}
            className="w-full resize-y rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-2.5 text-sm text-content-primary placeholder:text-content-tertiary"
          />
          {descriptionError ? (
            <p role="alert" className="text-xs text-content-error">
              {descriptionError}
            </p>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs tabular-nums text-content-tertiary">
              {nextDescription.length} / {DESCRIPTION_MAX}
            </span>
            <Button
              type="submit"
              size="xs"
              variant="neutral"
              loading={savingDescription}
              disabled={savingDescription || nextDescription.trim() === (description ?? '').trim()}
            >
              Save
            </Button>
          </div>
        </form>
      </section>

      <section className="showcase-card grid gap-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-content-primary">Visual cover &amp; profile pin</h2>
          <Button
            size="xs"
            variant={pinned ? 'primary' : 'neutral'}
            icon={<DrawingPinFilledIcon />}
            loading={pinBusy}
            onClick={() => void togglePin()}
          >
            {pinned ? 'Pinned' : 'Pin to profile'}
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-[220px_1fr] sm:items-center">
          <div className="overflow-hidden rounded-xl border border-bolt-elements-borderColor">
            <ProjectPreviewTile
              name={projectName}
              seed={projectRef}
              siteUrl={siteUrl}
              siteFrameable={siteFrameable}
              coverUrl={coverUrl}
              pinned={pinned}
            />
          </div>
          <div className="grid gap-2.5">
            <p className="text-xs leading-relaxed text-content-secondary">
              Captured when you ship live, or upload a PNG, JPEG, or WebP.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {siteUrl ? (
                <Button
                  size="xs"
                  variant="neutral"
                  icon={<ReloadIcon />}
                  loading={capturingCover}
                  disabled={uploadingCover}
                  onClick={() => void refreshLiveCover()}
                >
                  Refresh screenshot
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="neutral"
                icon={<ImageIcon />}
                loading={uploadingCover}
                disabled={capturingCover}
                onClick={() => coverInputRef.current?.click()}
              >
                Upload image
              </Button>
              <input
                ref={coverInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={(event) => void handleCoverFile(event)}
              />
            </div>
          </div>
        </div>
      </section>

      <section className="showcase-card grid gap-3 p-5">
        <h2 className="text-sm font-semibold text-content-primary">Address</h2>
        <form className="grid gap-3" onSubmit={(event) => void submitRename(event)}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-content-secondary">{owner}/</span>
            <TextInput
              aria-label="App address"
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
            ? 'Anyone can open this app, try it, read its code, and remix it.'
            : 'Only you and people you share this app with can view it.'}
        </p>
        {visibilityBlock ? (
          <div
            role="alert"
            className="grid gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-content-primary"
          >
            <p className="font-medium">{visibilityBlock.message}</p>
            {visibilityBlock.findings.length > 0 ? (
              <>
                <ul className="list-disc pl-4 text-content-secondary">
                  {(showAllVisibilityFindings ? visibilityBlock.findings : visibilityBlock.findings.slice(0, 5)).map(
                    (item) => (
                      <li key={`${item.path}:${item.line ?? 'file'}:${item.label}`}>
                        <code className="font-mono">{item.line ? `${item.path}:${item.line}` : item.path}</code>:{' '}
                        {item.label}
                      </li>
                    ),
                  )}
                </ul>
                {visibilityBlock.findings.length > 5 ? (
                  <div>
                    <Button
                      size="xs"
                      variant="subtle"
                      onClick={() => setShowAllVisibilityFindings((current) => !current)}
                    >
                      {showAllVisibilityFindings ? 'Show fewer' : `Show ${visibilityBlock.findings.length - 5} more`}
                    </Button>
                  </div>
                ) : null}
                <div>
                  <Button
                    size="xs"
                    variant="neutral"
                    icon={copiedSecretFix ? <CheckIcon /> : <CopyIcon />}
                    onClick={() => void copySecretFixPrompt()}
                  >
                    {copiedSecretFix ? 'Copied' : 'Copy fix prompt'}
                  </Button>
                </div>
              </>
            ) : null}
          </div>
        ) : null}
      </section>

      <WorkerSecretsSection projectId={projectId} />

      <CustomDomainsSection projectId={projectId} />

      <section className="showcase-card flex flex-wrap items-center justify-between gap-3 p-5">
        <h2 className="text-sm font-semibold text-content-primary">Sharing</h2>
        <Button size="xs" variant="neutral" icon={<PersonIcon />} onClick={() => setShowShare(true)}>
          Manage access
        </Button>
      </section>

      <section className="showcase-card flex flex-wrap items-center justify-between gap-3 border-red-500/30 p-5">
        <div className="grid gap-0.5">
          <h2 className="text-sm font-semibold text-content-error">Delete project</h2>
          <p className="text-xs text-content-secondary">
            Permanently removes this project, its code, and its live deployment.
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

function WorkerSecretsSection({ projectId }: { projectId: string }) {
  const [data, setData] = useState<ProjectSecretsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [deletingName, setDeletingName] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(
    (signal?: AbortSignal) =>
      loadProjectSecrets(projectId, signal)
        .then((loaded) => {
          if (!signal?.aborted) {
            setData(loaded);
            setError(null);
          }
        })
        .catch((cause) => {
          if (!signal?.aborted) {
            setError(messageOf(cause, 'Secrets could not be loaded.'));
          }
        }),
    [projectId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = name.trim();
    if (!cleaned || !value) {
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      await setProjectSecret(projectId, cleaned, value);
      setName('');
      setValue('');
      lazyToast.success(`Saved secret ${cleaned}.`);
      await load();
    } catch (cause) {
      setFormError(messageOf(cause, 'The secret could not be saved.'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (secretName: string) => {
    setDeletingName(secretName);
    try {
      await deleteProjectSecret(projectId, secretName);
      lazyToast.success(`Deleted secret ${secretName}.`);
      await load();
    } catch (cause) {
      lazyToast.error(messageOf(cause, 'The secret could not be deleted.'));
    } finally {
      setDeletingName(null);
    }
  };

  return (
    <section className="showcase-card grid gap-3 p-5">
      <div className="grid gap-0.5">
        <h2 className="text-sm font-semibold text-content-primary">Secrets</h2>
        <p className="text-xs text-content-secondary">Values are not shown again after saving.</p>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-bolt-elements-icon-error">
          {error}
        </p>
      ) : !data ? (
        <p className="flex items-center gap-2 text-xs text-content-secondary" role="status">
          <Spinner /> Loading secrets…
        </p>
      ) : !data.workerName ? (
        <p className="text-xs text-content-secondary">Publish this app once before adding secrets.</p>
      ) : (
        <>
          {data.secrets.length > 0 ? (
            <ul className="divide-y divide-bolt-elements-borderColor rounded-md border border-bolt-elements-borderColor text-xs">
              {data.secrets.map((secret) => (
                <li key={secret.name} className="flex items-center justify-between gap-2 px-3 py-2">
                  <code className="font-mono text-content-primary">{secret.name}</code>
                  <Button
                    size="xs"
                    variant="subtle"
                    loading={deletingName === secret.name}
                    onClick={() => void remove(secret.name)}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-content-tertiary">No secrets yet.</p>
          )}
          <form className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]" onSubmit={(e) => void submit(e)}>
            <TextInput
              aria-label="Secret name"
              placeholder="API_KEY"
              value={name}
              disabled={saving}
              spellCheck={false}
              autoComplete="off"
              className="font-mono text-xs"
              onChange={(event) => setName(event.target.value)}
            />
            <TextInput
              aria-label="Secret value"
              type="password"
              placeholder="Secret value"
              value={value}
              disabled={saving}
              autoComplete="new-password"
              className="font-mono text-xs"
              onChange={(event) => setValue(event.target.value)}
            />
            <Button
              type="submit"
              size="xs"
              variant="neutral"
              disabled={saving || !name.trim() || !value}
              loading={saving}
            >
              Save
            </Button>
          </form>
          {formError ? (
            <p role="alert" className="text-xs text-bolt-elements-icon-error">
              {formError}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

function CustomDomainsSection({ projectId }: { projectId: string }) {
  const [data, setData] = useState<ProjectDomainsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hostname, setHostname] = useState('');
  const [adding, setAdding] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(
    (signal?: AbortSignal) =>
      loadProjectDomains(projectId, signal)
        .then((loaded) => {
          if (!signal?.aborted) {
            setData(loaded);
            setError(null);
          }
        })
        .catch((cause) => {
          if (!signal?.aborted) {
            setError(messageOf(cause, 'Custom domains could not be loaded.'));
          }
        }),
    [projectId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = hostname.trim();
    if (!cleaned) {
      return;
    }
    setAdding(true);
    setFormError(null);
    try {
      await addProjectDomain(projectId, cleaned);
      setHostname('');
      lazyToast.success(`Added ${cleaned}.`);
      await load();
    } catch (cause) {
      setFormError(messageOf(cause, 'The custom domain could not be added.'));
    } finally {
      setAdding(false);
    }
  };

  const remove = async (id: string, host: string) => {
    setRemovingId(id);
    try {
      await deleteProjectDomain(projectId, id);
      lazyToast.success(`Removed ${host}.`);
      await load();
    } catch (cause) {
      lazyToast.error(messageOf(cause, 'The custom domain could not be removed.'));
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <section className="showcase-card grid gap-3 p-5">
      <div className="grid gap-0.5">
        <h2 className="text-sm font-semibold text-content-primary">Custom domains</h2>
        <p className="text-xs text-content-secondary">
          {data?.zones.length
            ? 'Attach a custom domain to this project.'
            : 'Every live project gets its own GhostBuild URL automatically.'}
        </p>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-bolt-elements-icon-error">
          {error}
        </p>
      ) : !data ? (
        <p className="flex items-center gap-2 text-xs text-content-secondary" role="status">
          <Spinner /> Loading domains…
        </p>
      ) : !data.workerName ? (
        <p className="text-xs text-content-secondary">Ship this project live once to manage domains.</p>
      ) : (
        <>
          {data.domains.length > 0 ? (
            <ul className="divide-y divide-bolt-elements-borderColor rounded-md border border-bolt-elements-borderColor text-xs">
              {data.domains.map((domain) => (
                <li key={domain.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <a
                    href={`https://${domain.hostname}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-content-link hover:underline"
                  >
                    {domain.hostname}
                    <ExternalLinkIcon className="size-3" aria-hidden />
                  </a>
                  <Button
                    size="xs"
                    variant="subtle"
                    loading={removingId === domain.id}
                    onClick={() => void remove(domain.id, domain.hostname)}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-content-tertiary">
              {data.zones.length > 0 ? 'No custom domains yet.' : 'Custom domain verification is coming soon.'}
            </p>
          )}
          {data.zones.length > 0 ? (
            <>
              <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => void submit(e)}>
                <TextInput
                  aria-label="Custom domain"
                  placeholder={`app.${data.zones[0]!.name}`}
                  value={hostname}
                  disabled={adding}
                  spellCheck={false}
                  autoComplete="off"
                  className="max-w-xs font-mono text-xs"
                  onChange={(event) => setHostname(event.target.value)}
                />
                <Button
                  type="submit"
                  size="xs"
                  variant="neutral"
                  disabled={adding || !hostname.trim()}
                  loading={adding}
                >
                  Add
                </Button>
              </form>
              <p className="text-xs text-content-tertiary">
                Available domains: {data.zones.map((zone) => zone.name).join(', ')}
              </p>
            </>
          ) : null}
          {formError ? (
            <p role="alert" className="text-xs text-bolt-elements-icon-error">
              {formError}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
