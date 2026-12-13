import { lazy, Suspense, useState, type FormEvent } from 'react';
import { ChatBubbleIcon, ExternalLinkIcon, RocketIcon } from '~/components/ui/inline-icons';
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
import { PostLink } from './ShowcaseLinks';
import { ShowcaseViewerProvider, useShowcaseViewer } from './ViewerContext';

const Modal = lazy(() => import('@ui/Modal').then((module) => ({ default: module.Modal })));

/**
 * A person's public profile at `/<username>`: avatar, name, bio, and a clean list of their public projects
 * (both code-only projects and projects shipped live to Cloudflare).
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
  const own = viewer?.signedIn === true && viewer.me.username === person.username;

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
    <main className="mx-auto w-full max-w-4xl px-4 pb-16 pt-6 sm:px-6 sm:pt-10">
      <header className="flex items-start gap-5 sm:gap-8">
        <span className="shrink-0 sm:hidden">
          <Avatar name={person.name} image={person.image} size={64} />
        </span>
        <span className="hidden shrink-0 sm:block">
          <Avatar name={person.name} image={person.image} size={96} />
        </span>
        <div className="grid min-w-0 flex-1 gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h1 className="truncate text-xl font-semibold text-content-primary sm:text-2xl">{person.name}</h1>
              <p className="text-sm text-content-secondary">
                @{person.username} · {countLabel(person.projects, 'public project')}
              </p>
            </div>
            {own ? <EditBioButton bio={person.bio} onSaved={(bio) => setPerson({ ...person, bio })} /> : null}
          </div>
          {person.bio ? (
            <p className="max-w-2xl whitespace-pre-line text-sm text-content-primary wrap-anywhere">{person.bio}</p>
          ) : null}
        </div>
      </header>

      <section aria-label="Public projects" className="mt-8 border-t border-bolt-elements-borderColor pt-6">
        {projects.length === 0 ? (
          <div className="grid justify-items-center gap-2 py-16 text-center">
            <p className="text-base font-semibold text-content-primary">No public projects yet</p>
            <p className="max-w-sm text-sm text-content-secondary">
              {own
                ? 'Make a project public in its Settings to list it on your profile.'
                : `When ${person.name} shares a public project, it appears here.`}
            </p>
          </div>
        ) : (
          <ul className="showcase-card divide-y divide-bolt-elements-borderColor overflow-hidden">
            {projects.map((project) => (
              <ProjectProfileRow key={project.id} project={project} />
            ))}
          </ul>
        )}
        {next ? (
          <div className="mt-6 flex justify-center">
            <Button variant="neutral" loading={loadingMore} onClick={more}>
              Load more projects
            </Button>
          </div>
        ) : null}
      </section>
    </main>
  );
}

function ProjectProfileRow({ project }: { project: PublicProjectView }) {
  const when = timeAgo(project.updatedAt);
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 px-4 py-4">
      <div className="grid min-w-0 flex-1 gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <PostLink path={project.path} className="truncate text-base font-semibold text-content-link hover:underline">
            {project.name}
          </PostLink>
          {project.siteUrl ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
              <RocketIcon className="size-3" aria-hidden />
              Live
            </span>
          ) : (
            <span className="rounded-full border border-bolt-elements-borderColor px-2 py-0.5 text-[11px] font-medium text-content-secondary">
              Code
            </span>
          )}
        </div>
        {project.description ? (
          <p className="line-clamp-2 text-sm text-content-secondary wrap-anywhere">{project.description}</p>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-content-tertiary">
          <span>Updated {/^\d/.test(when) ? `${when} ago` : when}</span>
          {project.remixedFrom ? (
            <span>
              Remixed from{' '}
              <PostLink path={project.remixedFrom.path} className="text-content-secondary hover:underline">
                {project.remixedFrom.username}/{project.remixedFrom.title}
              </PostLink>
            </span>
          ) : null}
          {project.commentCount > 0 ? (
            <span className="inline-flex items-center gap-1">
              <ChatBubbleIcon className="size-3" aria-hidden />
              {project.commentCount}
            </span>
          ) : null}
        </div>
      </div>
      {project.siteUrl ? (
        <a
          href={project.siteUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-2.5 text-xs font-medium text-content-primary no-underline hover:bg-bolt-elements-background-depth-2"
        >
          Open live site
          <ExternalLinkIcon className="size-3.5" aria-hidden />
        </a>
      ) : null}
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
      onSaved(await setBio(text));
      setOpen(false);
    } catch (cause) {
      setError(messageOf(cause, 'That couldn’t be saved. Try again.'));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <Button size="xs" variant="neutral" onClick={() => setOpen(true)}>
        Edit bio
      </Button>
      {open ? (
        <Suspense fallback={null}>
          <Modal onClose={() => setOpen(false)} title="Edit bio">
            <form className="grid gap-3 text-sm" onSubmit={(event) => void submit(event)}>
              <textarea
                rows={3}
                maxLength={BIO_MAX}
                aria-label="Bio"
                value={text}
                onChange={(event) => setText(event.target.value)}
                className="w-full resize-y rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-2.5 text-content-primary focus:border-(--cc-accent) focus:outline-hidden"
                autoFocus
              />
              <p className="text-right text-xs tabular-nums text-content-tertiary">
                {text.length} / {BIO_MAX}
              </p>
              {error ? (
                <p role="alert" className="text-content-error">
                  {error}
                </p>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button variant="neutral" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" loading={saving}>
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
