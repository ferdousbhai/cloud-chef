import { lazy, Suspense, useState, type FormEvent } from 'react';
import { ChatBubbleIcon, CheckIcon, ExternalLinkIcon, Share2Icon } from '~/components/ui/inline-icons';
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
import { Avatar } from './Avatar';
import { ProjectPreviewTile } from './ProjectPreview';
import { PostLink } from './ShowcaseLinks';
import { ShowcaseViewerProvider, useShowcaseViewer } from './ViewerContext';

const Modal = lazy(() => import('@ui/Modal').then((module) => ({ default: module.Modal })));

/**
 * Instagram-inspired visual profile at `/<username>`: circular avatar with studio ring, display name, handle,
 * live stats, bio, 1-click profile sharing, and a responsive visual preview grid of public projects.
 */
export function PersonPage({
  person,
  projects,
  next,
}: {
  person: PublicPerson;
  projects: PublicProjectView[];
  next: ShowcaseCursor | null;
}) {
  return (
    <ShowcaseViewerProvider projectIds={[]}>
      <PersonPageContent person={person} projects={projects} next={next} />
    </ShowcaseViewerProvider>
  );
}

function PersonPageContent({
  person: initialPerson,
  projects: firstProjects,
  next: firstNext,
}: {
  person: PublicPerson;
  projects: PublicProjectView[];
  next: ShowcaseCursor | null;
}) {
  const { viewer } = useShowcaseViewer();
  const [person, setPerson] = useState(initialPerson);
  const [projects, setProjects] = useState(firstProjects);
  const [next, setNext] = useState(firstNext);
  const [loadingMore, setLoadingMore] = useState(false);
  const [copiedProfile, setCopiedProfile] = useState(false);
  const own = viewer?.signedIn === true && viewer.me.username === person.username;
  const liveCount = projects.filter((project) => Boolean(project.siteUrl)).length;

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

  const more = () => {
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
                {own ? <EditBioButton bio={person.bio} onSaved={(bio) => setPerson({ ...person, bio })} /> : null}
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
            <div className="flex flex-wrap items-center gap-4 text-xs text-content-secondary">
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
        {projects.length === 0 ? (
          <div className="grid justify-items-center gap-2 py-16 text-center">
            <p className="text-base font-semibold text-content-primary">No public projects yet</p>
            <p className="max-w-sm text-sm text-content-secondary">
              {own
                ? 'Switch any project to Public in its Settings to showcase it here.'
                : `When ${person.name} shares a public project, it appears here.`}
            </p>
          </div>
        ) : (
          <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {projects.map((project) => (
              <ProjectProfileTile key={project.id} project={project} />
            ))}
          </ul>
        )}
        {next ? (
          <div className="mt-8 flex justify-center">
            <Button variant="neutral" loading={loadingMore} onClick={more}>
              Load more
            </Button>
          </div>
        ) : null}
      </section>
    </main>
  );
}

function ProjectProfileTile({ project }: { project: PublicProjectView }) {
  const when = timeAgo(project.updatedAt);
  return (
    <li className="visual-project-card flex min-w-0 flex-col overflow-hidden rounded-2xl border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1">
      <ProjectPreviewTile
        name={project.name}
        seed={`${project.owner.username}/${project.slug}`}
        siteUrl={project.siteUrl}
        siteFrameable={project.siteFrameable}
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
          <div className="ml-auto flex items-center gap-2.5">
            {project.commentCount > 0 ? (
              <span className="inline-flex items-center gap-1 tabular-nums">
                <ChatBubbleIcon className="size-3.5" aria-hidden />
                {project.commentCount}
              </span>
            ) : null}
            {project.siteUrl ? (
              <a
                href={project.siteUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Open ${project.name} live site`}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-bolt-elements-borderColor px-2.5 py-0.5 text-[11px] font-medium text-content-secondary no-underline transition-colors hover:border-content-secondary/40 hover:bg-bolt-elements-background-depth-3 hover:text-content-primary"
              >
                Visit
                <ExternalLinkIcon className="size-3" aria-hidden />
              </a>
            ) : null}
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
