import { lazy, Suspense, useState, type ReactNode } from 'react';
import { BrandLink } from '~/components/BrandLink';
import { Button } from '@ui/Button';
import { authClient, retrySession, signInWithGoogle } from '~/lib/auth-client';
import { trackFunnelEvent } from '~/lib/funnel';
import { messageOf } from '~/lib/json-request';
import { classNames } from '~/utils/classNames';

const ChooseUsernamePrompt = lazy(() =>
  import('~/components/settings/UsernameForm').then((module) => ({ default: module.ChooseUsernamePrompt })),
);

/**
 * Google-only sign-in card for CloudChef.
 * Signed-out users click one button ("Continue with Google"); signed-in users immediately get their personal space.
 */
export function SignInPrompt({
  title,
  description,
  initialError = null,
  returnTo,
  showBrand = true,
  embedded = false,
}: {
  title: string;
  description?: string;
  initialError?: string | null;
  /** Where signing in returns to; this page by default. */
  returnTo?: string;
  showBrand?: boolean;
  /** Render directly as an inline card (e.g. inside the signed-out Homepage) without a full-screen page shell. */
  embedded?: boolean;
}) {
  const { data: session, error: sessionError } = authClient.useSession();

  if (!session && sessionError) {
    return (
      <PromptCard title={title} showBrand={showBrand} embedded={embedded}>
        <SessionCheckError className="mt-4" />
      </PromptCard>
    );
  }
  if (session) {
    return (
      <PromptCard title="You’re signed in" showBrand={showBrand} embedded={embedded}>
        <Suspense fallback={null}>
          <ChooseUsernamePrompt />
        </Suspense>
      </PromptCard>
    );
  }
  return (
    <PromptCard title={title} showBrand={showBrand} embedded={embedded}>
      {description ? <p className="mt-2 text-sm text-content-secondary text-pretty">{description}</p> : null}
      <GoogleSignInButton initialError={initialError} returnTo={returnTo} compact={!title && !description} />
    </PromptCard>
  );
}

function returnURLFor(returnTo: string | undefined): string {
  return returnTo ? new URL(returnTo, window.location.origin).href : window.location.href;
}

function GoogleSignInButton({
  initialError = null,
  returnTo,
  compact = false,
}: {
  initialError?: string | null;
  returnTo?: string;
  compact?: boolean;
}) {
  const [error, setError] = useState<string | null>(initialError);
  const [busy, setBusy] = useState(false);

  const continueWithGoogle = async () => {
    trackFunnelEvent('sign_in_click', compact ? 'home_hero' : 'sign_in_page');
    setBusy(true);
    setError(null);
    try {
      await signInWithGoogle(returnURLFor(returnTo));
    } catch (failure) {
      setError(messageOf(failure, 'Unable to start Google sign-in.'));
      setBusy(false);
    }
  };

  return (
    <div className={classNames('grid gap-3', compact ? 'mt-0' : 'mt-6')}>
      {error ? (
        <p className="text-sm text-content-error" role="alert">
          {error}
        </p>
      ) : null}
      <Button
        size="lg"
        variant="neutral"
        className="w-full justify-center gap-2.5 rounded-full! border border-black/15! bg-white! px-6! py-3 text-sm font-medium text-[#111318]! shadow-sm hover:bg-neutral-100!"
        loading={busy}
        onClick={() => void continueWithGoogle()}
      >
        <GoogleMark />
        Continue with Google
      </Button>
    </div>
  );
}

export function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden className="shrink-0">
      <path
        fill="#EA4335"
        d="M9 3.48c1.69 0 2.83.73 3.48 1.34l2.54-2.48C13.46.89 11.43 0 9 0 5.48 0 2.44 2.02.96 4.96l2.91 2.26C4.6 5.05 6.62 3.48 9 3.48z"
      />
      <path
        fill="#4285F4"
        d="M17.64 9.2c0-.74-.06-1.28-.19-1.84H9v3.34h4.96c-.1.83-.64 2.08-1.84 2.92l2.84 2.2c1.7-1.57 2.68-3.88 2.68-6.62z"
      />
      <path
        fill="#FBBC05"
        d="M3.88 10.78A5.54 5.54 0 0 1 3.58 9c0-.62.11-1.22.29-1.78L.96 4.96A9.008 9.008 0 0 0 0 9c0 1.45.35 2.82.96 4.04l2.92-2.26z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.84-2.2c-.76.53-1.78.9-3.12.9-2.38 0-4.4-1.57-5.12-3.74L.97 13.04C2.45 15.98 5.48 18 9 18z"
      />
    </svg>
  );
}

/** Shown when `/api/auth/session` could not be checked, so a blip is never mistaken for being signed out. */
export function SessionCheckError({ className }: { className?: string }) {
  return (
    <div className={classNames('grid gap-3', className)} role="alert">
      <p className="text-sm text-content-secondary">
        Couldn&apos;t check if you&apos;re signed in. Check your internet connection and try again.
      </p>
      <div>
        <Button size="sm" variant="neutral" onClick={retrySession}>
          Try again
        </Button>
      </div>
    </div>
  );
}

function PromptCard({
  title,
  showBrand,
  embedded,
  children,
}: {
  title: string;
  showBrand: boolean;
  embedded: boolean;
  children: ReactNode;
}) {
  if (embedded) {
    return (
      <div className="mx-auto w-full max-w-xs text-center">
        {title ? (
          <h1 className="font-display text-2xl font-medium tracking-tight text-content-primary text-balance">
            {title}
          </h1>
        ) : null}
        {children}
      </div>
    );
  }

  const card = (
    <div className="showcase-card mx-auto w-full max-w-md p-6 text-center sm:p-7">
      {showBrand ? (
        <div className="mb-5 flex justify-center">
          <BrandLink />
        </div>
      ) : null}
      {title ? (
        <h1 className="font-display text-2xl font-medium tracking-tight text-content-primary text-balance">{title}</h1>
      ) : null}
      {children}
    </div>
  );

  return <div className="app-page-shell flex min-h-full items-center px-4 py-8">{card}</div>;
}
