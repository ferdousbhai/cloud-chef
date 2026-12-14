import { useEffect, useState } from 'react';
import {
  CodeIcon,
  DrawingPinFilledIcon,
  EnterFullScreenIcon,
  ExitFullScreenIcon,
  ExternalLinkIcon,
  LockClosedIcon,
} from '~/components/ui/inline-icons';
import { classNames } from '~/utils/classNames';

function hueFor(seed: string): number {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return hash % 360;
}

function tintBackground(seed: string): string {
  return `color-mix(in oklch, hsl(${hueFor(seed)} 55% 48%) 13%, var(--cc-background-tertiary))`;
}

function hostOf(siteUrl: string): string {
  try {
    return new URL(siteUrl).host;
  } catch {
    return siteUrl;
  }
}

/**
 * Screenshot-first project tile for Home, Explore, and Profile grids.
 * Shows the captured cover image un-dimmed; falls back to a scaled live iframe or a calm tinted title tile.
 * Status pills render only for exceptions (Shipping, Code, Pinned, Private) so live grids stay clean.
 */
export function ProjectPreviewTile({
  name,
  seed,
  siteUrl,
  siteFrameable = null,
  coverUrl = null,
  pinned = false,
  isPublic = true,
  showPrivacyBadge = false,
  shipping = false,
  href,
  className,
}: {
  name: string;
  seed: string;
  siteUrl: string | null;
  siteFrameable?: boolean | null;
  coverUrl?: string | null;
  pinned?: boolean;
  isPublic?: boolean;
  showPrivacyBadge?: boolean;
  shipping?: boolean;
  href?: string | null;
  className?: string;
}) {
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [failedCoverUrl, setFailedCoverUrl] = useState<string | null>(null);
  const showCover = Boolean(coverUrl) && failedCoverUrl !== coverUrl;
  const canEmbed = !showCover && Boolean(siteUrl) && siteFrameable !== false;

  const hasLeftBadge = shipping || !siteUrl || pinned;
  const hasRightBadge = showPrivacyBadge;

  const stage = (
    <div
      className={classNames(
        'project-preview-stage group relative aspect-16/10 w-full overflow-hidden select-none',
        className,
      )}
      style={showCover ? undefined : { background: tintBackground(seed) }}
    >
      {showCover && coverUrl ? (
        <img
          src={coverUrl}
          alt={`${name} preview`}
          loading="lazy"
          decoding="async"
          onError={() => setFailedCoverUrl(coverUrl)}
          className="absolute inset-0 size-full object-cover object-top transition-transform duration-300 ease-out group-hover:scale-[1.025]"
        />
      ) : (
        <>
          <div
            className={classNames(
              'absolute inset-0 flex flex-col justify-end p-5 text-left transition-opacity duration-300',
              canEmbed && frameLoaded ? 'opacity-0' : 'opacity-100',
            )}
          >
            <span className="max-w-full truncate font-display text-lg font-semibold tracking-tight text-content-primary sm:text-xl">
              {name}
            </span>
            {siteUrl ? (
              <span className="mt-1 max-w-full truncate font-mono text-xs text-content-secondary">
                {hostOf(siteUrl)}
              </span>
            ) : null}
          </div>

          {canEmbed && siteUrl ? (
            <iframe
              src={siteUrl}
              title={`${name} live preview`}
              loading="lazy"
              sandbox="allow-scripts allow-same-origin"
              referrerPolicy="no-referrer"
              tabIndex={-1}
              onLoad={() => setFrameLoaded(true)}
              className={classNames(
                'pointer-events-none absolute left-0 top-0 h-[250%] w-[250%] origin-top-left scale-[0.4] border-0 bg-white transition-opacity duration-300',
                frameLoaded ? 'opacity-100' : 'opacity-0',
              )}
            />
          ) : null}
        </>
      )}

      {hasLeftBadge || hasRightBadge ? (
        <div className="pointer-events-none absolute inset-x-2.5 top-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {shipping ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
                <span className="size-1.5 animate-pulse rounded-full bg-(--cc-content-warning)" aria-hidden />
                Shipping
              </span>
            ) : !siteUrl ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
                <CodeIcon className="size-3" aria-hidden />
                Code
              </span>
            ) : null}
            {pinned ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
                <DrawingPinFilledIcon className="size-2.5" aria-hidden />
                Pinned
              </span>
            ) : null}
          </div>
          {hasRightBadge ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
              {isPublic ? (
                'Public'
              ) : (
                <>
                  <LockClosedIcon className="size-2.5" aria-hidden />
                  Private
                </>
              )}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  if (!href) {
    return stage;
  }
  return (
    <a href={href} className="block overflow-hidden no-underline">
      {stage}
    </a>
  );
}

/** Compact external-link pill used on visual project cards. */
export function VisitSitePill({
  siteUrl,
  projectName,
  className,
}: {
  siteUrl: string;
  projectName: string;
  className?: string;
}) {
  return (
    <a
      href={siteUrl}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Open ${projectName} live site`}
      className={classNames(
        'inline-flex min-h-8 shrink-0 items-center gap-1 rounded-full border border-bolt-elements-borderColor px-2.5 text-xs font-medium text-content-secondary no-underline transition-colors hover:border-content-secondary/40 hover:bg-bolt-elements-background-depth-3 hover:text-content-primary',
        className,
      )}
    >
      Visit
      <ExternalLinkIcon className="size-3" aria-hidden />
    </a>
  );
}

/**
 * Interactive browser-framed live preview shown on `/<owner>/<slug>` when a project is live.
 */
export function InteractiveLivePreview({
  name,
  seed,
  siteUrl,
  siteFrameable = null,
  coverUrl = null,
}: {
  name: string;
  seed?: string;
  siteUrl: string;
  siteFrameable?: boolean | null;
  coverUrl?: string | null;
}) {
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [reloadKey, setReloadKey] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [failedCoverUrl, setFailedCoverUrl] = useState<string | null>(null);
  const showCover = Boolean(coverUrl) && failedCoverUrl !== coverUrl;

  useEffect(() => {
    if (!fullscreen) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreen]);

  if (siteFrameable === false) {
    return (
      <div className="showcase-card overflow-hidden">
        <div
          className="relative aspect-16/10 w-full overflow-hidden"
          style={showCover ? undefined : { background: tintBackground(seed ?? name) }}
        >
          {showCover && coverUrl ? (
            <img
              src={coverUrl}
              alt={`${name} live preview`}
              onError={() => setFailedCoverUrl(coverUrl)}
              className="absolute inset-0 size-full object-cover object-top"
            />
          ) : (
            <div className="absolute inset-0 flex flex-col justify-end p-6 pb-16 text-left">
              <span className="max-w-full truncate font-display text-2xl font-bold tracking-tight text-content-primary sm:text-4xl">
                {name}
              </span>
              <span className="mt-2 max-w-full truncate font-mono text-xs text-content-secondary">
                {hostOf(siteUrl)}
              </span>
            </div>
          )}
          <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-center justify-between gap-3 bg-linear-to-t from-black/70 to-transparent px-4 py-4 sm:px-5">
            <span className="inline-flex items-center gap-1.5 font-mono text-xs text-white/95">
              <span className="size-1.5 rounded-full bg-(--cc-content-success)" aria-hidden />
              {hostOf(siteUrl)}
            </span>
            <a
              href={siteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-semibold text-zinc-950 no-underline transition-colors hover:bg-zinc-100"
            >
              Open site
              <ExternalLinkIcon className="size-3.5" aria-hidden />
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={classNames(
        fullscreen
          ? 'fixed inset-0 z-50 flex flex-col bg-bolt-elements-background-depth-1'
          : 'showcase-card overflow-hidden',
      )}
    >
      <div className="grid grid-cols-[1fr_auto] items-center gap-2 border-b border-bolt-elements-borderColor bg-bolt-elements-background-depth-2/80 px-3 py-2 sm:grid-cols-[1fr_auto_1fr]">
        <div className="hidden items-center gap-1.5 sm:flex">
          <span className="size-2 rounded-full bg-(--cc-content-success)" aria-hidden />
          <span className="text-xs font-medium text-content-secondary">Live</span>
        </div>
        <a
          href={siteUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="flex min-w-0 items-center gap-1.5 truncate rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-3 py-1 font-mono text-xs text-content-secondary no-underline hover:text-content-primary"
        >
          <span className="size-1.5 shrink-0 rounded-full bg-(--cc-content-success) sm:hidden" aria-hidden />
          <span className="truncate">{hostOf(siteUrl)}</span>
        </a>
        <div className="flex items-center justify-end gap-1.5">
          <div
            role="group"
            aria-label="Preview size"
            className="hidden items-center rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-0.5 sm:inline-flex"
          >
            <button
              type="button"
              aria-pressed={viewport === 'desktop'}
              onClick={() => setViewport('desktop')}
              className={classNames(
                'rounded-md px-2.5 py-0.5 text-xs font-medium transition-colors',
                viewport === 'desktop'
                  ? 'bg-bolt-elements-background-depth-3 text-content-primary'
                  : 'text-content-secondary hover:text-content-primary',
              )}
            >
              Desktop
            </button>
            <button
              type="button"
              aria-pressed={viewport === 'mobile'}
              onClick={() => setViewport('mobile')}
              className={classNames(
                'rounded-md px-2.5 py-0.5 text-xs font-medium transition-colors',
                viewport === 'mobile'
                  ? 'bg-bolt-elements-background-depth-3 text-content-primary'
                  : 'text-content-secondary hover:text-content-primary',
              )}
            >
              Mobile
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              setLoaded(false);
              setReloadKey((count) => count + 1);
            }}
            className="min-h-8 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-2.5 text-xs font-medium text-content-secondary hover:text-content-primary"
          >
            Reload
          </button>
          <button
            type="button"
            aria-label={fullscreen ? 'Exit fullscreen preview' : 'Fullscreen preview'}
            onClick={() => setFullscreen((open) => !open)}
            className="hidden min-h-8 items-center gap-1 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-2.5 text-xs font-medium text-content-secondary hover:text-content-primary sm:inline-flex"
          >
            {fullscreen ? (
              <>
                <ExitFullScreenIcon className="size-3.5" aria-hidden />
                Exit
              </>
            ) : (
              <EnterFullScreenIcon className="size-3.5" aria-hidden />
            )}
          </button>
          <a
            href={siteUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-content-primary px-2.5 text-xs font-medium text-bolt-elements-background-depth-1 no-underline hover:opacity-90"
          >
            Open
            <ExternalLinkIcon className="size-3" aria-hidden />
          </a>
        </div>
      </div>
      <div
        className={classNames(
          'relative flex justify-center bg-bolt-elements-background-depth-2/40',
          fullscreen ? 'min-h-0 flex-1 p-2 sm:p-4' : 'p-0 sm:p-4',
        )}
      >
        {!loaded ? (
          showCover && coverUrl ? (
            <img
              src={coverUrl}
              alt=""
              aria-hidden
              onError={() => setFailedCoverUrl(coverUrl)}
              className="pointer-events-none absolute inset-0 size-full object-cover object-top opacity-90 sm:inset-4 sm:size-auto sm:rounded-xl"
            />
          ) : (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0 animate-pulse rounded-none bg-bolt-elements-background-depth-3/50 sm:inset-4 sm:rounded-xl"
            />
          )
        ) : null}
        <iframe
          key={reloadKey}
          src={siteUrl}
          title={`${name} live app`}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          referrerPolicy="no-referrer"
          onLoad={() => setLoaded(true)}
          className={classNames(
            'relative border-0 bg-white transition-all duration-200',
            fullscreen ? 'h-full' : 'h-[70vh] min-h-[420px] max-h-[760px]',
            viewport === 'mobile'
              ? 'w-[390px] max-w-full rounded-2xl border border-bolt-elements-borderColor shadow-md'
              : 'w-full sm:rounded-xl sm:border sm:border-bolt-elements-borderColor',
          )}
        />
      </div>
    </div>
  );
}
