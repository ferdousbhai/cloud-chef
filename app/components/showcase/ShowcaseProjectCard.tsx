import { HeartFilledIcon, HeartIcon } from '~/components/ui/inline-icons';
import type { PublicProjectView } from '~/lib/showcase';
import { classNames } from '~/utils/classNames';
import { Avatar } from './Avatar';
import { ProjectPreviewTile, VisitSitePill } from './ProjectPreview';
import { PersonLink, PostLink } from './ShowcaseLinks';

/**
 * Shared visual-first project tile card used on Home, Explore, and Profile pages.
 */
export function ShowcaseProjectCard({
  project,
  showOwner = true,
  showDescription = true,
  showPinned = false,
  showVisit = true,
  like,
}: {
  project: PublicProjectView;
  showOwner?: boolean;
  showDescription?: boolean;
  showPinned?: boolean;
  showVisit?: boolean;
  like?: {
    liked: boolean;
    count: number;
    onToggle: () => void;
  };
}) {
  return (
    <li className="visual-project-card flex min-w-0 flex-col overflow-hidden rounded-2xl border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1">
      <ProjectPreviewTile
        name={project.name}
        seed={`${project.owner.username}/${project.slug}`}
        siteUrl={project.siteUrl}
        siteFrameable={project.siteFrameable}
        coverUrl={project.coverUrl}
        pinned={showPinned && Boolean(project.pinned)}
        href={project.path}
      />
      <div className="flex flex-1 flex-col gap-1.5 p-3.5 sm:p-4">
        <div className="flex items-center justify-between gap-2">
          <PostLink
            path={project.path}
            className="line-clamp-1 min-w-0 text-sm font-semibold tracking-tight text-content-primary hover:underline sm:text-[15px]"
          >
            {project.name}
          </PostLink>
          {!showOwner && like ? (
            <LikePill projectName={project.name} liked={like.liked} count={like.count} onToggle={like.onToggle} />
          ) : null}
        </div>

        {showDescription && project.description ? (
          <p className="line-clamp-2 text-xs leading-relaxed text-content-secondary wrap-anywhere">
            {project.description}
          </p>
        ) : null}

        {showOwner || (showVisit && project.siteUrl) ? (
          <div className="mt-auto flex items-center gap-2 pt-2 text-xs text-content-secondary">
            {showOwner ? (
              <PersonLink
                username={project.owner.username}
                className="flex min-w-0 items-center gap-2 text-content-secondary hover:text-content-primary hover:underline"
              >
                <Avatar name={project.owner.name} image={project.owner.image} size={20} />
                <span className="truncate font-mono text-xs">@{project.owner.username}</span>
              </PersonLink>
            ) : null}
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              {showOwner && like ? (
                <LikePill projectName={project.name} liked={like.liked} count={like.count} onToggle={like.onToggle} />
              ) : null}
              {showVisit && project.siteUrl ? (
                <VisitSitePill siteUrl={project.siteUrl} projectName={project.name} />
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </li>
  );
}

function LikePill({
  projectName,
  liked,
  count,
  onToggle,
}: {
  projectName: string;
  liked: boolean;
  count: number;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={liked}
      aria-label={liked ? `Unlike ${projectName}` : `Like ${projectName}`}
      onClick={onToggle}
      className={classNames(
        'like-button inline-flex min-h-8 items-center gap-1 rounded-full px-2 text-xs font-mono font-medium tabular-nums transition-colors',
        liked
          ? 'text-content-accent'
          : 'text-content-tertiary hover:bg-bolt-elements-background-depth-3 hover:text-content-primary',
      )}
    >
      {liked ? <HeartFilledIcon className="size-3.5" aria-hidden /> : <HeartIcon className="size-3.5" aria-hidden />}
      {count > 0 ? <span>{count}</span> : null}
    </button>
  );
}
