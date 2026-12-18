import { useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Button } from '@ui/Button';
import { LinkButton } from '~/components/ui/LinkButton';
import { loadBillingStatus, openBillingPortal, startHostingCheckout, type BillingStatus } from '~/lib/billing-api';
import { authClient, signInWithGoogle } from '~/lib/auth-client';
import type { PaidHostingPlan } from '~/lib/hosting-plans';
import { messageOf } from '~/lib/json-request';
import { lazyToast } from '~/lib/lazy-toast';
import { ShowcaseShell } from './ShowcaseShell';

const PLANS = [
  {
    id: 'starter' as const,
    name: 'Starter',
    price: '$5',
    cadence: '/ month',
    tagline: 'For personal sites, tools, and static or lightweight apps.',
    specs: [
      { label: 'Projects', value: '3' },
      { label: 'Requests / mo', value: '1M' },
      { label: 'Storage', value: '1 GB' },
      { label: 'Deploys / day', value: '10' },
      { label: 'Collaborators', value: '1 / project' },
      { label: 'Apps', value: 'Static & lightweight HTTPS' },
    ],
  },
  {
    id: 'pro' as const,
    name: 'Pro',
    price: '$20',
    cadence: '/ month',
    highlighted: true,
    tagline: 'For full-stack apps with databases, storage, and KV.',
    specs: [
      { label: 'Projects', value: '20' },
      { label: 'Requests / mo', value: '10M' },
      { label: 'Storage', value: '5 GB' },
      { label: 'Deploys / day', value: '60' },
      { label: 'Collaborators', value: '5 / project' },
      { label: 'Add-ons', value: 'DB, storage, KV, ghostbuild.json' },
    ],
  },
  {
    id: 'scale' as const,
    name: 'Scale',
    price: '$50',
    cadence: '/ month',
    tagline: 'For high-traffic apps and larger teams.',
    specs: [
      { label: 'Projects', value: '50' },
      { label: 'Requests / mo', value: '50M' },
      { label: 'Storage', value: '25 GB' },
      { label: 'Deploys / day', value: '150' },
      { label: 'Collaborators', value: '15 / project' },
      { label: 'Add-ons', value: 'DB, storage, KV, higher limits' },
    ],
  },
] as const;

const FAQ = [
  {
    q: 'Why is it $5-$50/mo with no AI credits?',
    a: 'GhostBuild has no built-in AI and no token markup. You use the Claude, Codex, or Gemini subscription you already pay for; GhostBuild stores your code and hosts it live.',
  },
  {
    q: 'What happens if my app gets a traffic spike?',
    a: 'We check usage daily and email you at 80% of your plan allowance so you can upgrade to Pro or Scale. There are no surprise overage bills; if you outgrow Scale, email support@ghostbuild.dev for custom hosting.',
  },
  {
    q: 'Do I keep my code if I cancel?',
    a: 'Yes. Every project is a standard git repo you can clone or download as a ZIP anytime, even after canceling.',
  },
  {
    q: 'How do I connect my AI agent?',
    a: 'Add https://ghostbuild.dev/mcp in Gemini (web + Android/iOS), Claude (web, mobile, desktop, Chrome & Claude Code), Antigravity (desktop & agy CLI), ChatGPT/Codex, or Chrome extensions, or push with git. Changes to main ship live to *.ghostbuild.dev automatically.',
  },
  {
    q: 'Are apps isolated from each other?',
    a: 'Yes. Each project gets its own deployment, its own *.ghostbuild.dev origin, project-scoped DB/KV/storage, and runtime secrets kept out of GhostBuild’s database.',
  },
  {
    q: 'Can I switch plans or cancel anytime?',
    a: 'Yes. Upgrade, downgrade, or cancel in one click from Settings > Manage billing.',
  },
] as const;

function requestedCheckoutPlan(): PaidHostingPlan | null {
  if (!('window' in globalThis)) {
    return null;
  }
  const param = new URLSearchParams(window.location.search).get('checkout');
  return param === 'starter' || param === 'pro' || param === 'scale' ? param : null;
}

function checkoutCanceledOnLoad(): boolean {
  return 'window' in globalThis && new URLSearchParams(window.location.search).get('billing') === 'canceled';
}

export function PricingPage({ initialStripeEnabled }: { initialStripeEnabled: boolean }) {
  const { data: session } = authClient.useSession();
  const [billing, setBilling] = useState<BillingStatus | null>(null);
  const [busyPlan, setBusyPlan] = useState<PaidHostingPlan | 'portal' | 'sign-in' | null>(null);
  const [pendingCheckout, setPendingCheckout] = useState<PaidHostingPlan | null>(requestedCheckoutPlan);
  const [checkoutCanceled, setCheckoutCanceled] = useState(checkoutCanceledOnLoad);
  const autoCheckoutStarted = useRef(false);

  useEffect(() => {
    if (!checkoutCanceled) {
      return;
    }
    const url = new URL(window.location.href);
    if (url.searchParams.has('billing')) {
      url.searchParams.delete('billing');
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, [checkoutCanceled]);

  useEffect(() => {
    if (!session) {
      return undefined;
    }
    const controller = new AbortController();
    loadBillingStatus(controller.signal)
      .then(setBilling)
      .catch(() => undefined);
    return () => controller.abort();
  }, [session]);

  const stripeEnabled = billing ? billing.stripeEnabled : initialStripeEnabled;
  const hasActivePaidSub = billing?.subscription?.status === 'active' || billing?.subscription?.status === 'trialing';

  const startPaid = async (plan: PaidHostingPlan) => {
    setBusyPlan(plan);
    try {
      const url = hasActivePaidSub ? await openBillingPortal() : await startHostingCheckout(plan);
      window.location.assign(url);
    } catch (error) {
      lazyToast.error(messageOf(error, 'Could not start checkout right now.'));
      setBusyPlan(null);
    }
  };

  const startSignIn = async (key: PaidHostingPlan | 'sign-in', returnPath: string) => {
    setBusyPlan(key);
    try {
      await signInWithGoogle(new URL(returnPath, window.location.origin).href);
    } catch (error) {
      lazyToast.error(messageOf(error, 'Unable to start Google sign-in.'));
      setBusyPlan(null);
    }
  };

  useEffect(() => {
    if (!session || !billing || !pendingCheckout || autoCheckoutStarted.current) {
      return;
    }
    autoCheckoutStarted.current = true;
    const url = new URL(window.location.href);
    url.searchParams.delete('checkout');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    if (!billing.stripeEnabled || billing.tier === pendingCheckout) {
      void Promise.resolve().then(() => setPendingCheckout(null));
      return;
    }
    const openUrl = hasActivePaidSub ? openBillingPortal() : startHostingCheckout(pendingCheckout);
    void openUrl
      .then((target) => {
        window.location.assign(target);
      })
      .catch((error) => {
        lazyToast.error(messageOf(error, 'Could not start checkout right now.'));
        setPendingCheckout(null);
      });
  }, [billing, hasActivePaidSub, pendingCheckout, session]);

  return (
    <ShowcaseShell>
      <main className="mx-auto grid w-full max-w-5xl gap-12 px-4 py-10 sm:px-6 sm:py-16">
        <header className="grid max-w-2xl gap-3">
          <h1 className="font-display text-3xl font-medium tracking-[-0.035em] text-content-primary sm:text-5xl">
            Simple hosting, no AI markup.
          </h1>
          <p className="text-sm leading-relaxed text-content-secondary sm:text-base">
            Use the Claude, Codex, or Gemini subscription you already pay for. GhostBuild stores your code and hosts it
            live.
          </p>
        </header>

        <section aria-label="Hosting plans" className="grid gap-5">
          {checkoutCanceled ? (
            <div
              role="status"
              className="showcase-card flex items-center justify-between gap-3 px-4 py-3 text-xs text-content-secondary"
            >
              <span>Checkout canceled. Your plan did not change.</span>
              <button
                type="button"
                className="font-medium text-content-primary hover:underline"
                onClick={() => setCheckoutCanceled(false)}
              >
                Dismiss
              </button>
            </div>
          ) : null}
          <div className="grid gap-5 md:grid-cols-3">
            {PLANS.map((plan) => {
              const isCurrent = billing?.tier === plan.id;
              const highlighted = 'highlighted' in plan && plan.highlighted;

              return (
                <div
                  key={plan.id}
                  className={`showcase-card flex flex-col gap-6 p-6 ${highlighted ? 'border-border-selected/45' : ''}`}
                >
                  <div className="grid gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="font-display text-lg font-semibold text-content-primary">{plan.name}</h2>
                      {isCurrent ? (
                        <span className="rounded-full bg-background-success px-2.5 py-0.5 text-xs font-medium text-content-success">
                          Current plan
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-baseline gap-1.5">
                      <span className="font-mono text-5xl font-semibold tracking-tight text-content-primary tabular-nums">
                        {plan.price}
                      </span>
                      <span className="font-mono text-xs text-content-tertiary">{plan.cadence}</span>
                    </div>
                    <p className="text-sm leading-relaxed text-content-secondary">{plan.tagline}</p>
                  </div>

                  <dl className="grid flex-1 divide-y divide-bolt-elements-borderColor border-y border-bolt-elements-borderColor text-sm">
                    {plan.specs.map((spec) => (
                      <div key={spec.label} className="flex items-baseline justify-between gap-4 py-2.5">
                        <dt className="shrink-0 text-content-tertiary">{spec.label}</dt>
                        <dd className="text-right font-mono text-xs text-content-primary tabular-nums">{spec.value}</dd>
                      </div>
                    ))}
                  </dl>

                  <div>
                    {isCurrent ? (
                      <LinkButton to="/settings" variant="neutral" size="sm" className="w-full justify-center">
                        Manage in Settings
                      </LinkButton>
                    ) : !stripeEnabled ? (
                      <div className="grid gap-1.5 text-center">
                        {session ? (
                          <LinkButton to="/settings" variant="neutral" size="sm" className="w-full justify-center">
                            Check plan in Settings
                          </LinkButton>
                        ) : (
                          <Button
                            size="sm"
                            variant="neutral"
                            className="w-full justify-center"
                            loading={busyPlan === 'sign-in'}
                            disabled={busyPlan !== null}
                            onClick={() => void startSignIn('sign-in', '/settings')}
                          >
                            Sign in with Google
                          </Button>
                        )}
                        <span className="text-xs text-content-tertiary">Invite-only beta; checkout opening soon</span>
                      </div>
                    ) : !session ? (
                      <Button
                        size="sm"
                        variant={highlighted ? 'primary' : 'neutral'}
                        className="w-full justify-center"
                        loading={busyPlan === plan.id}
                        disabled={busyPlan !== null}
                        onClick={() => void startSignIn(plan.id, `/pricing?checkout=${plan.id}`)}
                      >
                        {`Get ${plan.name}`}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant={highlighted ? 'primary' : 'neutral'}
                        className="w-full justify-center"
                        loading={busyPlan === plan.id || pendingCheckout === plan.id}
                        disabled={busyPlan !== null || pendingCheckout !== null}
                        onClick={() => void startPaid(plan.id)}
                      >
                        {hasActivePaidSub
                          ? plan.id === 'starter'
                            ? 'Switch plan'
                            : `Upgrade to ${plan.name}`
                          : `Choose ${plan.name}`}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-bolt-elements-borderColor pt-5 text-sm">
            <p className="text-content-secondary">
              <strong className="font-medium text-content-primary">Community</strong>{' '}
              <span className="font-mono text-xs text-content-tertiary">($0)</span>: browse public apps, comment, and
              edit shared projects. Invited friends host free (10 projects, 30 deploys/day, all add-ons).
            </p>
            {session ? (
              <LinkButton to="/explore" variant="neutral" size="xs">
                Explore live apps
              </LinkButton>
            ) : (
              <Button
                variant="neutral"
                size="xs"
                loading={busyPlan === 'sign-in'}
                disabled={busyPlan !== null}
                onClick={() => void startSignIn('sign-in', '/explore')}
              >
                Sign in with Google
              </Button>
            )}
          </div>
        </section>

        <section
          aria-label="Frequently asked questions"
          className="grid max-w-2xl gap-4 border-t border-bolt-elements-borderColor pt-10"
        >
          <h2 className="font-display text-xl font-medium tracking-tight text-content-primary">Questions</h2>
          <dl className="divide-y divide-bolt-elements-borderColor">
            {FAQ.map((item) => (
              <div key={item.q} className="grid gap-1.5 py-4">
                <dt className="text-sm font-semibold text-content-primary">{item.q}</dt>
                <dd className="text-sm leading-relaxed text-content-secondary">{item.a}</dd>
              </div>
            ))}
          </dl>
          <p className="pt-2 text-xs text-content-tertiary">
            <Link to="/terms" className="underline">
              Terms
            </Link>{' '}
            ·{' '}
            <Link to="/privacy" className="underline">
              Privacy
            </Link>{' '}
            ·{' '}
            <Link to="/security" className="underline">
              Security
            </Link>
          </p>
        </section>
      </main>
    </ShowcaseShell>
  );
}
