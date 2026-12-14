import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { CheckIcon, Share2Icon } from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { lazyToast } from '~/lib/lazy-toast';
import { messageOf } from '~/lib/json-request';
import { loadPersonProjects, setBio } from '~/lib/showcase-api';
import { BIO_MAX, countLabel, type PublicPerson, type PublicProjectView, type ShowcaseCursor } from '~/lib/showcase';
import { classNames } from '~/utils/classNames';
import { Avatar } from './Avatar';
import { ShowcaseProjectCard } from './ShowcaseProjectCard';
import { ShowcaseViewerProvider, useShowcaseViewer } from './ViewerContext';

const Modal = lazy(() => import('@ui/Modal').then((module) => ({ default: module.Modal })));

type ProfileFilter = 'all' | 'live' | 'private' | 'remixes';

/**
 * Minimalist visual profile at `/<username>`: avatar with live-apps ring, handle, mono stats, bio,
 * and a screenshot-first project grid.
 */
export function PersonPage({
  person: initialPerson,
  projects: firstProjects,
  next: firstNext,
}: {
  person: PublicPerson;
  projects: PublicProjectView[];
  next: ShowcaseCursor | null;
}) {
  const [person, setPerson] = useState(initialPerson);
  const [projects, setProjects] = useState(firstProjects);
  const [next, setNext] = useState(firstNext);
  const [loadingMore, setLoadingMore] = useState(false);

  const projectIds = useMemo(() => projects.map((project) => project.id), [projects]);
  const profileUsernames = useMemo(() => [person.username], [person.username]);

  const replaceProjects = useCallback((nextProjects: PublicProjectView[], nextCursor: ShowcaseCursor | null) => {
    setProjects(nextProjects);
    setNext(nextCursor);
  }, []);

  const loadMore = (includePrivate: boolean) => {
    setLoadingMore(true);
    loadPersonProjects(person.username, next, { includePrivate })
      .then((page) => {
        setProjects((current) => [...current, ...page.projects]);
        setNext(page.next);
      })
      .catch(() => lazyToast.error('More projects couldn’t be loaded. Try again.'))
      .finally(() => setLoadingMore(false));
  };

  return (
    <ShowcaseViewerProvider projectIds={projectIds} profileUsernames={profileUsernames}>
      <PersonPageContent
        person={person}
        projects={projects}
        next={next}
        loadingMore={loadingMore}
        onPersonChange={setPerson}
        onReplaceProjects={replaceProjects}
        onLoadMore={loadMore}
      />
    </ShowcaseViewerProvider>
  );
}

function PersonPageContent({
  person,
  projects,
  next,
  loadingMore,
  onPersonChange,
  onReplaceProjects,
  onLoadMore,
}: {
  person: PublicPerson;
  projects: PublicProjectView[];
  next: ShowcaseCursor | null;
  loadingMore: boolean;
  onPersonChange: (nextPerson: PublicPerson) => void;
  onReplaceProjects: (projects: PublicProjectView[], next: ShowcaseCursor | null) => void;
  onLoadMore: (includePrivate: boolean) => void;
}) {
  const { viewer, isFollowing, toggleFollow, hasLiked, likeCountFor, toggleLike } = useShowcaseViewer();
  const [copiedProfile, setCopiedProfile] = useState(false);
  const [filter, setFilter] = useState<ProfileFilter>('all');
  const own = viewer?.signedIn === true && viewer.me.username === person.username;
  const following = isFollowing(person.username);

  useEffect(() => {
    if (!own) {
      return;
    }
    const controller = new AbortController();
    loadPersonProjects(person.username, null, { includePrivate: true, signal: controller.signal })
      .then((page) => {
        if (!controller.signal.aborted) {
          onReplaceProjects(page.projects, page.next);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [own, person.username, onReplaceProjects]);

  const liveCount = projects.filter((project) => Boolean(project.siteUrl)).length;
  const privateCount = projects.filter((project) => !project.isPublic).length;
  const remixCount = projects.filter((project) => Boolean(project.remixedFrom)).length;
  const displayedProjectCount = own ? Math.max(person.projects, projects.length) : person.projects;
  const followers = person.followers ?? 0;
  const followingCount = person.following ?? 0;

  const showFilters = projects.length >= 2 && (liveCount < projects.length || privateCount > 0 || remixCount > 0);
  const filteredProjects =
    filter === 'live'
      ? projects.filter((project) => Boolean(project.siteUrl))
      : filter === 'private'
        ? projects.filter((project) => !project.isPublic)
        : filter === 'remixes'
          ? projects.filter((project) => Boolean(project.remixedFrom))
          : projects;

  const shareProfile = async () => {
    const profileUrl = `${window.location.origin}/${person.username}`;
    try {
      await navigator.clipboard.writeText(profileUrl);
      setCopiedProfile(true);
      lazyToast.success('Profile link copied.');
      window.setTimeout(() => setCopiedProfile(false), 2_000);
    } catch {
      lazyToast.error('Could not copy link.');
    }
  };

  return (
    <main className="mx-auto w-full max-w-6xl px-3 pb-16 pt-6 sm:px-6 sm:pt-10">
      <header className="grid gap-4">
        <div className="flex items-center gap-4 sm:gap-7">
          <div className={liveCount > 0 ? 'showcase-avatar-ring shrink-0' : 'shrink-0'}>
            <div className="rounded-full bg-bolt-elements-background-depth-2 p-0.5">
              <span className="sm:hidden">
                <Avatar name={person.name} image={person.image} size={68} />
              </span>
              <span className="hidden sm:block">
                <Avatar name={person.name} image={person.image} size={96} />
              </span>
            </div>
          </div>
          <div className="grid min-w-0 flex-1 gap-1.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h1 className="truncate font-display text-xl font-medium tracking-[-0.025em] text-content-primary sm:text-3xl">
                  {person.name}
                </h1>
                <p className="font-mono text-xs text-content-secondary sm:text-sm">@{person.username}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {own ? (
                  <EditBioButton bio={person.bio} onSaved={(bio) => onPersonChange({ ...person, bio })} />
                ) : (
                  <Button
                    size="xs"
                    variant={following ? 'neutral' : 'primary'}
                    aria-pressed={following}
                    onClick={() =>
                      toggleFollow(person.username, (result) => {
                        onPersonChange({ ...person, followers: result.followers });
                      })
                    }
                  >
                    {following ? 'Following' : 'Follow'}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="neutral"
                  icon={copiedProfile ? <CheckIcon /> : <Share2Icon />}
                  aria-label="Share profile link"
                  onClick={() => void shareProfile()}
                >
                  {copiedProfile ? 'Copied' : 'Share'}
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-content-secondary">
              <span>
                <strong className="font-mono font-semibold text-content-primary tabular-nums">
                  {displayedProjectCount}
                </strong>{' '}
                {displayedProjectCount === 1 ? 'project' : 'projects'}
              </span>
              {liveCount > 0 ? (
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-1.5 rounded-full bg-(--cc-content-success)" aria-hidden />
                  <strong className="font-mono font-semibold text-content-primary tabular-nums">
                    {liveCount}
                  </strong>{' '}
                  live
                </span>
              ) : null}
              <span>
                <strong className="font-mono font-semibold text-content-primary tabular-nums">{followers}</strong>{' '}
                {followers === 1 ? 'follower' : 'followers'}
              </span>
              {followingCount > 0 ? (
                <span>
                  <strong className="font-mono font-semibold text-content-primary tabular-nums">
                    {followingCount}
                  </strong>{' '}
                  following
                </span>
              ) : null}
            </div>
            {person.bio ? (
              <p className="mt-0.5 hidden max-w-2xl whitespace-pre-line text-sm leading-relaxed text-content-primary wrap-anywhere sm:block">
                {person.bio}
              </p>
            ) : null}
          </div>
        </div>
        {person.bio ? (
          <p className="whitespace-pre-line text-sm leading-relaxed text-content-primary wrap-anywhere sm:hidden">
            {person.bio}
          </p>
        ) : null}
      </header>

      <section aria-label="Public projects" className="mt-6 border-t border-bolt-elements-borderColor pt-6 sm:mt-8">
        {showFilters ? (
          <div role="tablist" aria-label="Filter projects" className="mb-5 flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: `All (${projects.length})` },
                ...(liveCount > 0 ? [{ id: 'live' as const, label: `Live (${liveCount})` }] : []),
                ...(privateCount > 0 ? [{ id: 'private' as const, label: `Private (${privateCount})` }] : []),
                ...(remixCount > 0 ? [{ id: 'remixes' as const, label: `Remixes (${remixCount})` }] : []),
              ] as const
            ).map((option) => (
              <button
                key={option.id}
                type="button"
                role="tab"
                aria-selected={filter === option.id}
                onClick={() => setFilter(option.id)}
                className={classNames(
                  'rounded-full px-3 py-1 text-xs font-medium transition-colors',
                  filter === option.id
                    ? 'bg-content-primary text-bolt-elements-background-depth-1'
                    : 'bg-bolt-elements-background-depth-2 text-content-secondary hover:bg-bolt-elements-background-depth-3 hover:text-content-primary',
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
        ) : null}

        {filteredProjects.length === 0 ? (
          <div className="grid justify-items-center gap-2 py-16 text-center">
            <p className="text-base font-semibold text-content-primary">
              {projects.length === 0 ? 'No public projects yet' : 'No projects in this view'}
            </p>
            <p className="max-w-sm text-sm text-content-secondary">
              {projects.length === 0
                ? own
                  ? 'Switch a project to Public in Settings to show it here.'
                  : `When ${person.name} shares a public project, it appears here.`
                : 'Switch back to All to see every public project.'}
            </p>
          </div>
        ) : (
          <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3">
            {filteredProjects.map((project) => (
              <ShowcaseProjectCard
                key={project.id}
                project={project}
                showOwner={false}
                showPinned
                showVisit={false}
                like={
                  project.isPublic
                    ? {
                        liked: hasLiked(project.id),
                        count: likeCountFor(project.id, project.likeCount ?? 0),
                        onToggle: () => toggleLike(project.id, project.likeCount ?? 0),
                      }
                    : undefined
                }
              />
            ))}
          </ul>
        )}
        {next ? (
          <div className="mt-8 flex justify-center">
            <Button variant="neutral" loading={loadingMore} onClick={() => onLoadMore(own)}>
              Load more
            </Button>
          </div>
        ) : null}
      </section>
    </main>
  );
}

function EditBioButton({ bio, onSaved }: { bio: string | null; onSaved: (bio: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(bio ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const saved = await setBio(text);
      onSaved(saved);
      setOpen(false);
    } catch (cause) {
      setError(messageOf(cause, 'Your bio couldn’t be saved.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Button
        size="xs"
        variant="neutral"
        onClick={() => {
          setText(bio ?? '');
          setError(null);
          setOpen(true);
        }}
      >
        Edit bio
      </Button>
      {open ? (
        <Suspense fallback={null}>
          <Modal onClose={saving ? undefined : () => setOpen(false)} title="Edit bio">
            <form className="grid gap-3 text-sm" onSubmit={(event) => void submit(event)}>
              <textarea
                rows={4}
                maxLength={BIO_MAX}
                value={text}
                disabled={saving}
                placeholder="Tell people what you build."
                onChange={(event) => setText(event.target.value)}
                className="w-full rounded-xl border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-2.5 text-sm text-content-primary"
              />
              <div className="flex items-center justify-between text-xs text-content-tertiary">
                <span>
                  {countLabel(text.length, 'character')} / {BIO_MAX}
                </span>
              </div>
              {error ? (
                <p role="alert" className="text-xs text-bolt-elements-icon-error">
                  {error}
                </p>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="subtle" disabled={saving} onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button size="sm" variant="primary" type="submit" loading={saving}>
                  Save
                </Button>
              </div>
            </form>
          </Modal>
        </Suspense>
      ) : null}
    </>
  );
}
