import { ExternalLinkIcon, HeartFilledIcon, HeartIcon } from '~/components/ui/inline-icons';
import { trackFunnelEvent } from '~/lib/funnel';
import type { PublicProjectView } from '~/lib/showcase';
import { classNames } from '~/utils/classNames';
import { Avatar } from './Avatar';
import { ProjectPreviewTile } from './ProjectPreview';
import { PersonLink, PostLink } from './ShowcaseLinks';

/**
 * Full-bleed artwork-first gallery tile (Midjourney-style): the live app screenshot fills the entire tile
 * unobstructed at rest, with title, creator, like, and Visit surfacing gently on hover, keyboard focus, or touch.
 */
export function ShowcaseProjectCard({
  project,
  showOwner = true,
  showPinned = false,
  showVisit = true,
  eager = false,
  like,
}: {
  project: PublicProjectView;
  showOwner?: boolean;
  showPinned?: boolean;
  showVisit?: boolean;
  eager?: boolean;
  like?: {
    liked: boolean;
    count: number;
    onToggle: () => void;
  };
}) {
  return (
    <li
      className="gallery-tile min-w-0"
      onClick={(event) => {
        const target = event.target instanceof Element ? event.target.closest('a') : null;
        if (target?.getAttribute('href') === project.path) {
          trackFunnelEvent('featured_app_click', project.path);
        }
      }}
    >
      <ProjectPreviewTile
        name={project.name}
        seed={`${project.owner.username}/${project.slug}`}
        siteUrl={project.siteUrl}
        siteFrameable={project.siteFrameable}
        coverUrl={project.coverUrl}
        pinned={showPinned && Boolean(project.pinned)}
        isPublic={project.isPublic}
        showPrivacyBadge={!project.isPublic}
        eager={eager}
        href={project.path}
      />

      <div className="gallery-tile-overlay pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-linear-to-t from-black/82 via-black/45 to-transparent px-3.5 pb-3 pt-10 text-white">
        <div className="pointer-events-auto grid min-w-0 gap-0.5">
          <PostLink
            path={project.path}
            className="line-clamp-1 text-sm font-medium tracking-tight text-white no-underline hover:underline"
          >
            {project.name}
          </PostLink>
          {showOwner ? (
            <PersonLink
              username={project.owner.username}
              className="flex min-w-0 items-center gap-1.5 text-white/75 no-underline hover:text-white"
            >
              <Avatar name={project.owner.name} image={project.owner.image} size={16} />
              <span className="truncate font-mono text-[11px]">@{project.owner.username}</span>
            </PersonLink>
          ) : null}
        </div>

        <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
          {like ? (
            <button
              type="button"
              aria-pressed={like.liked}
              aria-label={like.liked ? `Unlike ${project.name}` : `Like ${project.name}`}
              onClick={like.onToggle}
              className={classNames(
                'like-button inline-flex min-h-8 items-center gap-1 rounded-full bg-black/55 px-2.5 font-mono text-xs font-medium tabular-nums backdrop-blur-md transition-colors hover:bg-black/75',
                like.liked ? 'text-(--cc-content-accent)' : 'text-white/90 hover:text-white',
              )}
            >
              {like.liked ? (
                <HeartFilledIcon className="size-3.5" aria-hidden />
              ) : (
                <HeartIcon className="size-3.5" aria-hidden />
              )}
              {like.count > 0 ? <span>{like.count}</span> : null}
            </button>
          ) : null}
          {showVisit && project.siteUrl ? (
            <a
              href={project.siteUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${project.name} live site`}
              onClick={() => trackFunnelEvent('featured_app_click', `visit:${project.path}`)}
              className="inline-flex min-h-8 items-center gap-1 rounded-full bg-black/55 px-2.5 text-xs font-medium text-white/95 no-underline backdrop-blur-md transition-colors hover:bg-white hover:text-zinc-950"
            >
              Visit
              <ExternalLinkIcon className="size-3" aria-hidden />
            </a>
          ) : null}
        </div>
      </div>
    </li>
  );
}
