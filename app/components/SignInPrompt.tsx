import { lazy, Suspense, useState, type FormEvent, type ReactNode } from 'react';
import { BrandLink } from '~/components/BrandLink';
import { Button } from '@ui/Button';
import { TextInput } from '@ui/TextInput';
import {
  authClient,
  createCloudflareReturnURL,
  ReauthenticationRequiredError,
  retrySession,
  signInWithCloudflare,
  signOutOfCloudChef,
} from '~/lib/auth-client';
import { useGoogleOrEmailSignIn } from '~/lib/hooks/useGoogleOrEmailSignIn';
import { messageOf } from '~/lib/json-request';
import {
  ACCOUNT_MADE_WITH_CLOUDFLARE,
  ACCOUNT_MADE_WITH_PARAM,
  accountNoticeReturnURL,
  pageHasParam,
} from '~/lib/sign-in-account-notice';
import { CloudflareConnectLegalNotice } from '~/components/CloudflareConnectLegalNotice';
import { classNames } from '~/utils/classNames';

const ReauthenticatePrompt = lazy(() =>
  import('~/components/settings/ReauthenticatePrompt').then((module) => ({ default: module.ReauthenticatePrompt })),
);
const ChooseUsernamePrompt = lazy(() =>
  import('~/components/settings/UsernameForm').then((module) => ({ default: module.ChooseUsernamePrompt })),
);

/**
 * What someone sees when a page needs them signed in, or signed in with somewhere to build. Signed out, they
 * sign in with Google or an emailed link, which makes a CloudChef account if they have none; an account first
 * made with Cloudflare signs in with it from a small link. Signed in with nowhere to build yet, they choose
 * where their apps live (`ChooseSpace`).
 */
export function SignInPrompt({
  title,
  description,
  initialError = null,
  returnTo,
  showBrand = true,
}: {
  title: string;
  description?: string;
  initialError?: string | null;
  /** Where signing in returns to; this page by default. */
  returnTo?: string;
  showBrand?: boolean;
}) {
  const { data: session, error: sessionError } = authClient.useSession();

  if (!session && sessionError) {
    // The session couldn't be checked: offering to sign in would look like being signed out.
    return (
      <PromptCard title={title} showBrand={showBrand}>
        <SessionCheckError className="mt-4" />
      </PromptCard>
    );
  }
  if (session) {
    const hasSharedSpace = session.context !== null;
    return (
      <PromptCard
        title={hasSharedSpace ? 'Connect your Cloudflare account' : 'Where should your projects live?'}
        showBrand={showBrand}
      >
        <ChooseSpace initialError={initialError} returnTo={returnTo} />
        <Suspense fallback={null}>
          <ChooseUsernamePrompt />
        </Suspense>
      </PromptCard>
    );
  }
  return (
    <PromptCard title={title} showBrand={showBrand}>
      {description ? <p className="app-page-lede wrap-break-word">{description}</p> : null}
      <SignInOptions initialError={initialError} returnTo={returnTo} />
    </PromptCard>
  );
}

const LAST_SIGN_IN_KEY = 'cloudchef:last-sign-in';
type SignInMethod = 'google' | 'email' | 'cloudflare';

/** How this browser signed in last, so the page can mark it; kept only in this browser. */
function readLastSignIn(): SignInMethod | null {
  try {
    const stored = window.localStorage.getItem(LAST_SIGN_IN_KEY);
    return stored === 'google' || stored === 'email' || stored === 'cloudflare' ? stored : null;
  } catch {
    return null;
  }
}

function rememberSignIn(method: SignInMethod): void {
  try {
    window.localStorage.setItem(LAST_SIGN_IN_KEY, method);
  } catch {
    // Marking the last way in is a convenience; signing in works without it.
  }
}

/** Where signing in returns to, without the notice a sign-in before it left on the address. */
function returnURLFor(returnTo: string | undefined, options: { proveAddress?: boolean } = {}): string {
  const href = returnTo ? new URL(returnTo, window.location.origin).href : window.location.href;
  return createCloudflareReturnURL(accountNoticeReturnURL(href, options.proveAddress ?? false));
}

/**
 * Signing in, the same for everyone: Google, or a link emailed to any address. Either one makes an account for
 * someone new, and the page never says whether an address has one, except to the person who just proved it is
 * theirs: back from Google with an address an account made with Cloudflare already carries, they are told so
 * and offered Cloudflare (`AccountMadeWithCloudflare`).
 */
function SignInOptions({ initialError = null, returnTo }: { initialError?: string | null; returnTo?: string }) {
  const [error, setError] = useState<string | null>(initialError);
  const [email, setEmail] = useState('');
  const [emailSentTo, setEmailSentTo] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [lastUsed] = useState(readLastSignIn);
  const [madeWithCloudflare, setMadeWithCloudflare] = useState(() =>
    pageHasParam(ACCOUNT_MADE_WITH_PARAM, ACCOUNT_MADE_WITH_CLOUDFLARE),
  );
  const signIn = useGoogleOrEmailSignIn({
    onError: setError,
    onLinkSent: setEmailSentTo,
    failure: 'Unable to sign in.',
  });

  const sendLinkTo = (address: string) => {
    rememberSignIn('email');
    void signIn.emailLink(address, returnURLFor(returnTo));
  };
  const sendLink = (event: FormEvent) => {
    event.preventDefault();
    sendLinkTo(email.trim());
  };
  const continueWithGoogle = () => {
    rememberSignIn('google');
    void signIn.continueWithGoogle(returnURLFor(returnTo));
  };
  const continueWithCloudflare = async (options: { proveAddress?: boolean } = {}) => {
    rememberSignIn('cloudflare');
    setConnecting(true);
    setError(null);
    try {
      await signInWithCloudflare(returnURLFor(returnTo, options));
    } catch (failure) {
      setError(messageOf(failure, 'Unable to sign in.'));
    } finally {
      // Signing in navigates away on success.
      setConnecting(false);
    }
  };

  if (madeWithCloudflare) {
    return (
      <div className="mt-5 grid gap-3">
        {error ? (
          <p className="text-sm text-content-error" role="alert">
            {error}
          </p>
        ) : null}
        <p className="wrap-break-word text-sm text-content-secondary" role="status">
          That address already has a CloudChef account made with Cloudflare. Signing in links Google to it.
        </p>
        <Button
          size="lg"
          className="w-full"
          loading={connecting}
          onClick={() => void continueWithCloudflare({ proveAddress: true })}
        >
          Sign in with Cloudflare
        </Button>
        <p className="text-center text-xs text-content-tertiary">
          Not your account?{' '}
          <button
            type="button"
            className="font-medium text-content-secondary underline hover:text-content-primary disabled:opacity-50"
            disabled={connecting || signIn.busy !== null}
            onClick={() => {
              rememberSignIn('google');
              void signIn.continueWithGoogle(returnURLFor(returnTo), { separateAccount: true });
            }}
          >
            Make a new one with Google
          </button>{' '}
          or{' '}
          <button
            type="button"
            className="font-medium text-content-secondary underline hover:text-content-primary disabled:opacity-50"
            disabled={connecting || signIn.busy !== null}
            onClick={() => setMadeWithCloudflare(false)}
          >
            sign in another way
          </button>
          .
        </p>
        <CloudflareConnectLegalNotice className="mt-2 text-center" planNote={false} />
      </div>
    );
  }

  return (
    <div className="mt-5 grid gap-3">
      {error ? (
        <p className="text-sm text-content-error" role="alert">
          {error}
        </p>
      ) : null}
      <Button
        size="lg"
        className="relative w-full"
        loading={signIn.busy === 'google'}
        onClick={continueWithGoogle}
        icon={<GoogleMark />}
      >
        Continue with Google
        {lastUsed === 'google' ? <LastUsed /> : null}
      </Button>
      <div className="flex items-center gap-3 text-xs text-content-tertiary" aria-hidden>
        <span className="h-px flex-1 bg-bolt-elements-borderColor" />
        or
        <span className="h-px flex-1 bg-bolt-elements-borderColor" />
      </div>
      {emailSentTo ? (
        <div className="grid gap-3">
          <p className="wrap-break-word text-sm text-content-secondary" role="status">
            Sign-in link sent to <span className="break-all">{emailSentTo}</span>. Open it in this browser within 15
            minutes.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="neutral" loading={signIn.busy === 'email'} onClick={() => sendLinkTo(emailSentTo)}>
              Send it again
            </Button>
            <Button variant="subtle" disabled={signIn.busy === 'email'} onClick={() => setEmailSentTo(null)}>
              Use a different email
            </Button>
          </div>
        </div>
      ) : (
        <form className="grid gap-2" onSubmit={sendLink}>
          <TextInput
            type="email"
            required
            autoComplete="email"
            placeholder="you@example.com"
            aria-label="Email address"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <Button
            type="submit"
            size="lg"
            variant="neutral"
            className="relative w-full"
            loading={signIn.busy === 'email'}
          >
            Continue with email
            {lastUsed === 'email' ? <LastUsed /> : null}
          </Button>
        </form>
      )}
      <p className="mt-2 text-center text-xs text-content-tertiary">
        Made your account with Cloudflare?{' '}
        <button
          type="button"
          className="font-medium text-content-secondary underline hover:text-content-primary disabled:opacity-50"
          disabled={connecting}
          onClick={() => void continueWithCloudflare()}
        >
          Sign in with Cloudflare
        </button>
        {lastUsed === 'cloudflare' ? ' (last used)' : null}
      </p>
      <CloudflareConnectLegalNotice className="mt-2 text-center" planNote={false} />
    </div>
  );
}

function LastUsed() {
  return (
    <span className="absolute right-2 rounded-full bg-black/15 px-2 py-0.5 text-[11px] font-medium">Last used</span>
  );
}

function GoogleMark() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="size-4 rounded-full bg-white p-0.5">
      <path
        fill="#4285F4"
        d="M22.5 12.3c0-.8-.1-1.5-.2-2.3H12v4.3h5.9a5 5 0 0 1-2.2 3.3v2.8h3.6c2-1.9 3.2-4.7 3.2-8.1z"
      />
      <path
        fill="#34A853"
        d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.8c-1 .7-2.2 1.1-3.7 1.1-2.9 0-5.3-1.9-6.2-4.5H2.1v2.9A11 11 0 0 0 12 23z"
      />
      <path fill="#FBBC05" d="M5.8 14.1a6.6 6.6 0 0 1 0-4.2V7H2.1a11 11 0 0 0 0 10z" />
      <path fill="#EA4335" d="M12 5.4c1.6 0 3.1.6 4.2 1.7l3.2-3.2A11 11 0 0 0 2.1 7l3.7 2.9C6.7 7.3 9.1 5.4 12 5.4z" />
    </svg>
  );
}

/**
 * Signed in with nowhere to build yet: their own Cloudflare account, connected here, or a project someone else
 * shares with them, which they work on in that person's account.
 */
function ChooseSpace({ initialError = null, returnTo }: { initialError?: string | null; returnTo?: string }) {
  const { data: session } = authClient.useSession();
  const [busy, setBusy] = useState<'cloudflare' | 'sign-out' | null>(null);
  const [error, setError] = useState<string | null>(initialError);
  // Connecting Cloudflare to a Google or emailed-link account asks for a recent sign-in first.
  const [reauthenticateReason, setReauthenticateReason] = useState<string | null>(null);

  const run = async (kind: 'cloudflare' | 'sign-out', action: () => Promise<boolean>) => {
    setBusy(kind);
    setError(null);
    try {
      await action();
    } catch (failure) {
      if (failure instanceof ReauthenticationRequiredError) {
        setReauthenticateReason(failure.message);
        return;
      }
      const fallback = kind === 'sign-out' ? 'Unable to sign out. Please try again.' : 'Unable to connect.';
      setError(messageOf(failure, fallback));
    } finally {
      // Connecting and signing out navigate away on success.
      setBusy(null);
    }
  };

  if (!session) {
    return null;
  }
  const hasSharedSpace = session.context !== null;
  return (
    <div className="mt-4 grid gap-3">
      <p className="app-page-lede wrap-break-word">
        {hasSharedSpace ? (
          <>
            Projects shared with <span className="break-all">{session.user.email}</span> stay right where they are.
            Connect Cloudflare to create and ship your own projects.
          </>
        ) : (
          <>
            You&apos;re signed in as <span className="break-all">{session.user.email}</span>.
          </>
        )}
      </p>
      {error ? (
        <p className="text-sm text-content-error" role="alert">
          {error}
        </p>
      ) : null}
      {reauthenticateReason ? (
        <Suspense fallback={null}>
          <ReauthenticatePrompt
            className="text-sm text-content-secondary"
            reason={reauthenticateReason}
            next="come back here and choose again"
            onError={setError}
          />
        </Suspense>
      ) : null}
      <SpaceChoice
        title="In your own Cloudflare account"
        details={<CloudflareSteps />}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              loading={busy === 'cloudflare'}
              onClick={() => void run('cloudflare', () => signInWithCloudflare(returnURLFor(returnTo)))}
            >
              Connect Cloudflare
            </Button>
            {hasSharedSpace ? (
              <a href="/" className="text-xs font-medium text-content-secondary underline hover:text-content-primary">
                Back to your projects
              </a>
            ) : null}
          </div>
        }
      >
        Your code, builds, and shipped apps run in your account, and Cloudflare bills you for them.
      </SpaceChoice>
      {hasSharedSpace ? null : (
        <SpaceChoice title="On someone else's project">
          Ask the owner to share a project with <span className="break-all">{session.user.email}</span>. It runs in
          their Cloudflare account, so you don&apos;t need one.
        </SpaceChoice>
      )}
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-content-tertiary">
        <CloudflareConnectLegalNotice planNote={false} />
        <button
          type="button"
          className="font-medium text-content-secondary underline hover:text-content-primary disabled:opacity-50"
          disabled={busy === 'sign-out'}
          onClick={() => void run('sign-out', () => signOutOfCloudChef())}
        >
          Sign out
        </button>
      </div>
    </div>
  );
}

/** The trip to Cloudflare's site and back, in the order it happens. */
function CloudflareSteps() {
  return (
    <div className="grid gap-2 rounded-md bg-bolt-elements-background-depth-2 p-3">
      <h3 className="text-sm font-semibold text-content-primary">What happens next</h3>
      <ol className="grid list-decimal gap-1.5 pl-5 text-sm text-content-secondary">
        <li>Sign in to Cloudflare, or make a free account there.</li>
        <li>
          Turn on Cloudflare&apos;s Workers Paid plan if it isn&apos;t on yet. It starts at $5 a month, billed by
          Cloudflare.
        </li>
        <li>Approve CloudChef.</li>
      </ol>
    </div>
  );
}

function SpaceChoice({
  title,
  details,
  action,
  children,
}: {
  title: string;
  details?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-2 rounded-lg border border-bolt-elements-borderColor p-4">
      <h2 className="text-sm font-semibold text-content-primary">{title}</h2>
      <p className="wrap-break-word text-sm text-content-secondary">{children}</p>
      {details}
      {action ? <div>{action}</div> : null}
    </section>
  );
}

function PromptCard({
  title,
  showBrand = true,
  children,
}: {
  title: string;
  showBrand?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6">
      <section className="app-error-card app-card m-auto shrink-0" aria-labelledby="sign-in-heading">
        {showBrand ? <BrandLink /> : null}
        <h1 id="sign-in-heading" className={classNames('app-page-title text-2xl!', { 'mt-4': showBrand })}>
          {title}
        </h1>
        {children}
      </section>
    </div>
  );
}

/** Shown where a sign-in prompt would be when the session couldn't be checked, which isn't being signed out. */
export function SessionCheckError({ className }: { className?: string }) {
  return (
    <p className={classNames('text-sm text-content-error', className)} role="alert">
      Couldn&apos;t check your session.{' '}
      <button type="button" className="font-medium underline" onClick={retrySession}>
        Retry.
      </button>
    </p>
  );
}
