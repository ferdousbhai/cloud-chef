import { lazy, Suspense, useEffect, useState } from 'react';
import { CheckIcon, CopyIcon } from '@radix-ui/react-icons';
import { Button } from '@ui/Button';
import { LinkButton } from '~/components/ui/LinkButton';
import { HomeHeroCopy } from '~/components/HomeHeroCopy';
import { LazyToaster } from '~/components/ui/LazyToaster';
import { authClient } from '~/lib/auth-client';
import { captureProductEvent } from '~/lib/telemetry.client';

const ProjectsHome = lazy(() =>
  import('./projects/ProjectsHome.client').then((module) => ({ default: module.ProjectsHome })),
);

const QUICKSTART_STEPS = [
  'curl -fsSL https://cloudchef.build/install.sh | bash',
  'cloudchef auth login',
  'cloudchef repo create my-app --push',
].join('\n');

export function Homepage() {
  const { data: session, isPending } = authClient.useSession();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void captureProductEvent('landing_viewed');
  }, []);

  const signedInWithAccount = Boolean(session?.context);

  const copyQuickstart = async () => {
    try {
      await navigator.clipboard.writeText(QUICKSTART_STEPS);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      // Clipboard unavailable; code block stays selectable.
    }
  };

  return (
    <div className="cloudchef-home-shell grow p-4 sm:px-6 lg:px-8">
      <section className="cloudchef-home-copy mx-auto w-full max-w-6xl min-w-0" aria-labelledby="home-heading">
        <div className="grid gap-6 py-4 sm:py-8">
          <div className="grid max-w-2xl gap-3">
            <HomeHeroCopy headingId="home-heading" pitch={!signedInWithAccount} />
            {!isPending && !session ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <LinkButton to="/sign-in" variant="primary" size="sm">
                  Sign in
                </LinkButton>
                <LinkButton to="/explore" variant="neutral" size="sm">
                  Explore apps
                </LinkButton>
              </div>
            ) : !isPending && session && !session.context ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <LinkButton to="/sign-in" variant="primary" size="sm">
                  Connect Cloudflare
                </LinkButton>
                <LinkButton to="/explore" variant="neutral" size="sm">
                  Explore apps
                </LinkButton>
              </div>
            ) : null}
          </div>

          <div className="max-w-2xl rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-content-secondary">Ship from your machine or coding agent</span>
              <Button
                size="xs"
                variant="subtle"
                icon={copied ? <CheckIcon /> : <CopyIcon />}
                onClick={() => void copyQuickstart()}
              >
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            <pre className="overflow-x-auto font-mono text-xs leading-relaxed text-content-primary select-all">
              <code>{QUICKSTART_STEPS}</code>
            </pre>
            <p className="mt-2 text-xs text-content-tertiary">
              Every git repository lives in Cloudflare Artifacts and builds straight into your own Cloudflare account on
              push.
            </p>
          </div>
        </div>

        {session ? (
          <Suspense fallback={null}>
            <ProjectsHome />
          </Suspense>
        ) : null}
      </section>
      <LazyToaster active={Boolean(session)} />
    </div>
  );
}
