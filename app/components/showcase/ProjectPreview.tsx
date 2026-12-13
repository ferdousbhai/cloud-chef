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

/** Curated editorial studio gradients for project visual covers (deterministic per project name/slug). */
const COVER_PALETTES = [
  'from-rose-500/90 via-orange-500/80 to-amber-400/85',
  'from-indigo-600/90 via-violet-500/80 to-fuchsia-500/80',
  'from-emerald-600/90 via-teal-500/80 to-cyan-400/85',
  'from-sky-600/90 via-blue-600/80 to-indigo-500/85',
  'from-amber-500/90 via-rose-500/80 to-pink-500/85',
  'from-slate-800/95 via-indigo-700/85 to-sky-500/80',
  'from-fuchsia-600/90 via-purple-600/80 to-indigo-500/85',
  'from-teal-600/90 via-emerald-500/80 to-lime-400/80',
] as const;

function paletteFor(seed: string): string {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return COVER_PALETTES[hash % COVER_PALETTES.length]!;
}

function hostOf(siteUrl: string): string {
  try {
    return new URL(siteUrl).host;
  } catch {
    return siteUrl;
  }
}

/**
 * Visual cover tile for Explore, Home, and Profile grids: displays the real captured/uploaded cover screenshot
 * first (instant edge-cached image paint), falling back to a scaled live iframe when frameable, backed by a
 * deterministic studio gradient cover so every tile looks crisp immediately.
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
  const gradient = paletteFor(seed);

  const stage = (
    <div
      className={classNames(
        'project-preview-stage group relative aspect-16/10 w-full overflow-hidden bg-linear-to-br select-none',
        gradient,
        className,
      )}
    >
      {/* Subtle studio lighting sheen + fine dot texture */}
      <div
        aria-hidden
        className="absolute inset-0 opacity-20"
        style={{
          backgroundImage: 'radial-gradient(rgba(255,255,255,0.7) 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }}
      />
      <div
        aria-hidden
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(80% 65% at 50% 0%, rgba(255,255,255,0.22), transparent 65%), linear-gradient(180deg, transparent 55%, rgba(0,0,0,0.28) 100%)',
        }}
      />

      {/* Real visual cover image (auto-captured live screenshot or creator upload) */}
      {showCover && coverUrl ? (
        <>
          <img
            src={coverUrl}
            alt={`${name} preview`}
            loading="lazy"
            decoding="async"
            onError={() => setFailedCoverUrl(coverUrl)}
            className="absolute inset-0 size-full object-cover object-top transition-transform duration-300 ease-out group-hover:scale-[1.03]"
          />
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 bg-linear-to-b from-black/25 via-transparent to-black/25"
          />
        </>
      ) : (
        <>
          {/* Fallback / loading visual cover */}
          <div
            className={classNames(
              'absolute inset-0 flex flex-col items-center justify-center px-5 pb-3 pt-9 text-center text-white transition-opacity duration-300',
              canEmbed && frameLoaded ? 'opacity-0' : 'opacity-100',
            )}
          >
            <span className="max-w-full truncate font-display text-lg font-bold tracking-tight drop-shadow-xs sm:text-xl">
              {name}
            </span>
            {siteUrl ? (
              <span className="mt-2 max-w-[92%] truncate rounded-full bg-black/30 px-3 py-1 font-mono text-[11px] text-white/95 backdrop-blur-md">
                {hostOf(siteUrl)}
              </span>
            ) : null}
          </div>

          {/* Live scaled preview iframe when no cover screenshot exists yet */}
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

      {/* Top glass status pills */}
      <div className="pointer-events-none absolute inset-x-2.5 top-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {shipping ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-black/65 px-2.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-md">
              <span className="size-1.5 animate-pulse rounded-full bg-amber-400" aria-hidden />
              Shipping
            </span>
          ) : siteUrl ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-black/65 px-2.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-md">
              <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden />
              Live
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-black/55 px-2.5 py-0.5 text-[11px] font-medium text-white/95 backdrop-blur-md">
              <CodeIcon className="size-3" aria-hidden />
              Code
            </span>
          )}
          {pinned ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-medium text-amber-200 backdrop-blur-md">
              <DrawingPinFilledIcon className="size-2.5" aria-hidden />
              Pinned
            </span>
          ) : null}
        </div>
        {showPrivacyBadge ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white/95 backdrop-blur-md">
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
    </div>
  );

  if (!href) {
    return stage;
  }
  return (
    <a href={href} className="block overflow-hidden no-underline focus:outline-hidden">
      {stage}
    </a>
  );
}

/** Compact external-link pill used on visual project cards across Home, Explore, and Profiles. */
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
        'inline-flex shrink-0 items-center gap-1 rounded-full border border-bolt-elements-borderColor px-2.5 py-0.5 text-[11px] font-medium text-content-secondary no-underline transition-colors hover:border-content-secondary/40 hover:bg-bolt-elements-background-depth-3 hover:text-content-primary',
        className,
      )}
    >
      Visit
      <ExternalLinkIcon className="size-3" aria-hidden />
    </a>
  );
}

/**
 * Interactive browser-framed live preview hero shown on `/<owner>/<slug>` when a project is live.
 * Uses the captured cover image immediately on frame 0 (and as a rich launch hero when a site cannot be framed).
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
  const gradient = paletteFor(seed ?? name);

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
        <div className={classNames('relative aspect-16/10 w-full overflow-hidden bg-linear-to-br', gradient)}>
          {showCover && coverUrl ? (
            <img
              src={coverUrl}
              alt={`${name} live preview`}
              onError={() => setFailedCoverUrl(coverUrl)}
              className="absolute inset-0 size-full object-cover object-top"
            />
          ) : (
            <>
              <div
                aria-hidden
                className="absolute inset-0 opacity-20"
                style={{
                  backgroundImage: 'radial-gradient(rgba(255,255,255,0.7) 1px, transparent 1px)',
                  backgroundSize: '22px 22px',
                }}
              />
              <div className="absolute inset-0 flex flex-col items-center justify-center px-6 pb-12 text-center text-white">
                <span className="max-w-full truncate font-display text-2xl font-bold tracking-tight drop-shadow-xs sm:text-4xl">
                  {name}
                </span>
                <span className="mt-3 max-w-full truncate rounded-full bg-black/30 px-3.5 py-1 font-mono text-xs text-white/95 backdrop-blur-md">
                  {hostOf(siteUrl)}
                </span>
              </div>
            </>
          )}
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 bg-linear-to-t from-black/75 via-black/15 to-black/25"
          />
          <div className="absolute left-3.5 top-3.5 flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-black/65 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-md">
              <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden />
              Live
            </span>
            <span className="hidden rounded-full bg-black/50 px-2.5 py-1 font-mono text-[11px] text-white/90 backdrop-blur-md sm:inline-block">
              {hostOf(siteUrl)}
            </span>
          </div>
          <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-center justify-end gap-3 px-4 py-4 sm:px-5">
            <a
              href={siteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-semibold text-zinc-950 no-underline shadow-lg transition-colors hover:bg-zinc-100"
            >
              Launch live app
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
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bolt-elements-borderColor bg-bolt-elements-background-depth-2/80 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-300">
            <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />
            Live
          </span>
          <a
            href={siteUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="truncate font-mono text-xs text-content-secondary no-underline hover:text-content-primary hover:underline"
          >
            {hostOf(siteUrl)}
          </a>
        </div>
        <div className="flex items-center gap-1.5">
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
                'rounded-md px-2.5 py-0.5 text-[11px] font-medium transition-colors',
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
                'rounded-md px-2.5 py-0.5 text-[11px] font-medium transition-colors',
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
            className="rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-2.5 py-1 text-xs font-medium text-content-secondary hover:text-content-primary"
          >
            Reload
          </button>
          <button
            type="button"
            aria-label={fullscreen ? 'Exit fullscreen preview' : 'Fullscreen preview'}
            onClick={() => setFullscreen((open) => !open)}
            className="hidden items-center gap-1 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-2.5 py-1 text-xs font-medium text-content-secondary hover:text-content-primary sm:inline-flex"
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
            className="inline-flex items-center gap-1 rounded-lg bg-content-primary px-2.5 py-1 text-xs font-medium text-bolt-elements-background-depth-1 no-underline hover:opacity-90"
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
