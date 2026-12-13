import { useState } from 'react';
import { CodeIcon, ExternalLinkIcon, LockClosedIcon, RocketIcon } from '~/components/ui/inline-icons';
import { classNames } from '~/utils/classNames';

/** Curated editorial studio gradients for project visual covers (deterministic per project name/slug). */
const COVER_PALETTES = [
  'from-rose-500/85 via-orange-400/75 to-amber-300/80',
  'from-indigo-600/85 via-violet-500/75 to-fuchsia-400/80',
  'from-emerald-600/85 via-teal-500/75 to-cyan-400/80',
  'from-sky-600/85 via-blue-500/75 to-indigo-400/80',
  'from-amber-500/85 via-rose-500/75 to-pink-500/80',
  'from-slate-800/90 via-indigo-700/80 to-sky-500/75',
  'from-fuchsia-600/85 via-purple-600/75 to-indigo-500/80',
  'from-teal-600/85 via-emerald-500/75 to-lime-400/75',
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
 * Visual cover tile for Home cards and Profile grids: renders a scaled live preview when a site is live and
 * frameable, backed by a deterministic studio gradient cover so every project looks crisp immediately.
 */
export function ProjectPreviewTile({
  name,
  seed,
  siteUrl,
  siteFrameable = null,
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
  isPublic?: boolean;
  showPrivacyBadge?: boolean;
  shipping?: boolean;
  href?: string | null;
  className?: string;
}) {
  const [frameLoaded, setFrameLoaded] = useState(false);
  const canEmbed = Boolean(siteUrl) && siteFrameable !== false;
  const gradient = paletteFor(seed);

  const stage = (
    <div
      className={classNames(
        'project-preview-stage relative aspect-16/10 w-full overflow-hidden bg-linear-to-br select-none',
        gradient,
        className,
      )}
    >
      {/* Subtle dot grid texture over the cover gradient */}
      <div
        aria-hidden
        className="absolute inset-0 opacity-20"
        style={{
          backgroundImage: 'radial-gradient(rgba(255,255,255,0.65) 1px, transparent 1px)',
          backgroundSize: '18px 18px',
        }}
      />

      {/* Fallback / loading visual cover title */}
      <div
        className={classNames(
          'absolute inset-0 flex flex-col items-center justify-center p-5 text-center text-white transition-opacity duration-300',
          canEmbed && frameLoaded ? 'opacity-0' : 'opacity-100',
        )}
      >
        <span className="max-w-full truncate font-display text-lg font-bold tracking-tight drop-shadow-xs sm:text-xl">
          {name}
        </span>
        {siteUrl ? (
          <span className="mt-1 max-w-full truncate rounded-full bg-black/25 px-2.5 py-0.5 text-[11px] font-medium backdrop-blur-xs">
            {hostOf(siteUrl)}
          </span>
        ) : null}
      </div>

      {/* Live scaled preview iframe when the project has a live URL */}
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

      {/* Top status pills */}
      <div className="pointer-events-none absolute inset-x-2.5 top-2.5 flex items-center justify-between gap-2">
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

/**
 * Interactive browser-framed live preview hero shown on `/<owner>/<slug>` when a project is live.
 */
export function InteractiveLivePreview({
  name,
  siteUrl,
  siteFrameable = null,
}: {
  name: string;
  siteUrl: string;
  siteFrameable?: boolean | null;
}) {
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [reloadKey, setReloadKey] = useState(0);

  if (siteFrameable === false) {
    return (
      <div className="showcase-card flex flex-wrap items-center justify-between gap-3 p-5">
        <div className="grid gap-1">
          <p className="inline-flex items-center gap-2 text-sm font-semibold text-content-primary">
            <RocketIcon className="size-4 text-emerald-500" aria-hidden />
            Live at {hostOf(siteUrl)}
          </p>
          <p className="text-xs text-content-secondary">
            This app prefers opening in its own tab rather than an inline frame.
          </p>
        </div>
        <a
          href={siteUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-content-primary px-4 text-xs font-medium text-bolt-elements-background-depth-1 no-underline hover:opacity-90"
        >
          Open live app
          <ExternalLinkIcon className="size-3.5" aria-hidden />
        </a>
      </div>
    );
  }

  return (
    <div className="showcase-card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bolt-elements-borderColor bg-bolt-elements-background-depth-2/70 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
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
                'rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors',
                viewport === 'desktop'
                  ? 'bg-bolt-elements-background-depth-2 text-content-primary'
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
                'rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors',
                viewport === 'mobile'
                  ? 'bg-bolt-elements-background-depth-2 text-content-primary'
                  : 'text-content-secondary hover:text-content-primary',
              )}
            >
              Mobile
            </button>
          </div>
          <button
            type="button"
            onClick={() => setReloadKey((count) => count + 1)}
            className="rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-2.5 py-1 text-xs font-medium text-content-secondary hover:text-content-primary"
          >
            Reload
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
      <div className="flex justify-center bg-bolt-elements-background-depth-2/40 p-0 sm:p-4">
        <iframe
          key={reloadKey}
          src={siteUrl}
          title={`${name} live app`}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          referrerPolicy="no-referrer"
          className={classNames(
            'h-[70vh] min-h-[420px] max-h-[760px] border-0 bg-white transition-all duration-200',
            viewport === 'mobile'
              ? 'w-[390px] max-w-full rounded-2xl border border-bolt-elements-borderColor shadow-md'
              : 'w-full sm:rounded-xl sm:border sm:border-bolt-elements-borderColor',
          )}
        />
      </div>
    </div>
  );
}
