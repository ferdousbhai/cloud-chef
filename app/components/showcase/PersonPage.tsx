import { lazy, Suspense, useMemo, useState, type FormEvent } from 'react';
import { ChatBubbleIcon, CheckIcon, HeartFilledIcon, HeartIcon, Share2Icon } from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { lazyToast } from '~/lib/lazy-toast';
import { messageOf } from '~/lib/json-request';
import { loadPersonProjects, setBio } from '~/lib/showcase-api';
import {
  BIO_MAX,
  countLabel,
  timeAgo,
  type PublicPerson,
  type PublicProjectView,
  type ShowcaseCursor,
} from '~/lib/showcase';
import { classNames } from '~/utils/classNames';
import { Avatar } from './Avatar';
import { ProjectPreviewTile, VisitSitePill } from './ProjectPreview';
import { PostLink } from './ShowcaseLinks';
import { ShowcaseViewerProvider, useShowcaseViewer } from './ViewerContext';

const Modal = lazy(() => import('@ui/Modal').then((module) => ({ default: module.Modal })));

type ProfileFilter = 'all' | 'live' | 'remixes';

/**
 * Instagram-inspired visual profile at `/<username>`: circular avatar with studio ring, display name, handle,
 * live stats, follow/share controls, bio, and a responsive visual showcase grid of public projects.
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

  const loadMore = () => {
    setLoadingMore(true);
    loadPersonProjects(person.username, next)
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
  onLoadMore,
}: {
  person: PublicPerson;
  projects: PublicProjectView[];
  next: ShowcaseCursor | null;
  loadingMore: boolean;
  onPersonChange: (nextPerson: PublicPerson) => void;
  onLoadMore: () => void;
}) {
  const { viewer, isFollowing, toggleFollow } = useShowcaseViewer();
  const [copiedProfile, setCopiedProfile] = useState(false);
  const [filter, setFilter] = useState<ProfileFilter>('all');
  const own = viewer?.signedIn === true && viewer.me.username === person.username;
  const following = isFollowing(person.username);
  const liveCount = projects.filter((project) => Boolean(project.siteUrl)).length;
  const remixCount = projects.filter((project) => Boolean(project.remixedFrom)).length;
  const followers = person.followers ?? 0;
  const followingCount = person.following ?? 0;

  const showFilters = projects.length >= 2 && (liveCount < projects.length || remixCount > 0);
  const filteredProjects =
    filter === 'live'
      ? projects.filter((project) => Boolean(project.siteUrl))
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
    <main className="mx-auto w-full max-w-5xl px-4 pb-16 pt-5 sm:px-6 sm:pt-10">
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
                <h1 className="truncate font-display text-xl font-bold tracking-tight text-content-primary sm:text-3xl">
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
                <strong className="font-semibold text-content-primary tabular-nums">{person.projects}</strong>{' '}
                {person.projects === 1 ? 'project' : 'projects'}
              </span>
              {liveCount > 0 ? (
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden />
                  <strong className="font-semibold text-content-primary tabular-nums">{liveCount}</strong> live
                </span>
              ) : null}
              <span>
                <strong className="font-semibold text-content-primary tabular-nums">{followers}</strong>{' '}
                {followers === 1 ? 'follower' : 'followers'}
              </span>
              {followingCount > 0 ? (
                <span>
                  <strong className="font-semibold text-content-primary tabular-nums">{followingCount}</strong>{' '}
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
                  ? 'Switch any project to Public in its Settings to showcase it here.'
                  : `When ${person.name} shares a public project, it appears here.`
                : 'Try switching back to All to see every public project.'}
            </p>
          </div>
        ) : (
          <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {filteredProjects.map((project) => (
              <ProjectProfileTile key={project.id} project={project} />
            ))}
          </ul>
        )}
        {next ? (
          <div className="mt-8 flex justify-center">
            <Button variant="neutral" loading={loadingMore} onClick={onLoadMore}>
              Load more
            </Button>
          </div>
        ) : null}
      </section>
    </main>
  );
}

function ProjectProfileTile({ project }: { project: PublicProjectView }) {
  const { hasLiked, likeCountFor, toggleLike } = useShowcaseViewer();
  const liked = hasLiked(project.id);
  const likeCount = likeCountFor(project.id, project.likeCount ?? 0);
  const when = timeAgo(project.updatedAt);

  return (
    <li className="visual-project-card flex min-w-0 flex-col overflow-hidden rounded-2xl border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1">
      <ProjectPreviewTile
        name={project.name}
        seed={`${project.owner.username}/${project.slug}`}
        siteUrl={project.siteUrl}
        siteFrameable={project.siteFrameable}
        coverUrl={project.coverUrl}
        pinned={Boolean(project.pinned)}
        href={project.path}
      />
      <div className="flex flex-1 flex-col gap-2 p-4">
        <PostLink
          path={project.path}
          className="line-clamp-1 text-[15px] font-semibold tracking-tight text-content-primary hover:underline"
        >
          {project.name}
        </PostLink>
        {project.description ? (
          <p className="line-clamp-2 text-xs leading-relaxed text-content-secondary wrap-anywhere">
            {project.description}
          </p>
        ) : null}
        <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-2 text-xs text-content-tertiary">
          <span>{/^\d/.test(when) ? `${when} ago` : when}</span>
          {project.remixedFrom ? (
            <span className="truncate">
              Remix of{' '}
              <PostLink path={project.remixedFrom.path} className="text-content-secondary hover:underline">
                @{project.remixedFrom.username}/{project.remixedFrom.title}
              </PostLink>
            </span>
          ) : null}
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              aria-pressed={liked}
              aria-label={liked ? `Unlike ${project.name}` : `Like ${project.name}`}
              onClick={() => toggleLike(project.id, project.likeCount ?? 0)}
              className={classNames(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums transition-colors',
                liked
                  ? 'bg-rose-500/15 text-rose-500'
                  : 'text-content-tertiary hover:bg-bolt-elements-background-depth-3 hover:text-content-primary',
              )}
            >
              {liked ? (
                <HeartFilledIcon className="size-3.5" aria-hidden />
              ) : (
                <HeartIcon className="size-3.5" aria-hidden />
              )}
              {likeCount > 0 ? <span>{likeCount}</span> : null}
            </button>
            {project.commentCount > 0 ? (
              <span className="inline-flex items-center gap-1 tabular-nums">
                <ChatBubbleIcon className="size-3.5" aria-hidden />
                {project.commentCount}
              </span>
            ) : null}
            {project.siteUrl ? <VisitSitePill siteUrl={project.siteUrl} projectName={project.name} /> : null}
          </div>
        </div>
      </div>
    </li>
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
