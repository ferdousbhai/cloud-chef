import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Button } from '@ui/Button';
import { CheckIcon } from '~/components/ui/inline-icons';
import { LinkButton } from '~/components/ui/LinkButton';
import { loadBillingStatus, openBillingPortal, startHostingCheckout, type BillingStatus } from '~/lib/billing-api';
import { authClient } from '~/lib/auth-client';
import type { PaidHostingPlan } from '~/lib/hosting-plans';
import { messageOf } from '~/lib/json-request';
import { lazyToast } from '~/lib/lazy-toast';
import { ShowcaseShell } from './ShowcaseShell';

const TIERS = [
  {
    id: 'community' as const,
    name: 'Community',
    price: '$0',
    cadence: 'forever',
    tagline: 'Explore live apps, collaborate on shared projects, or host free with a personal invite.',
    features: [
      'Browse & try every public live app',
      'Like, follow creators, and join comment threads',
      'Edit & push to projects shared with you',
      'Invited friends: 10 projects, 30 deploys/day & all add-ons',
    ],
  },
  {
    id: 'starter' as const,
    name: 'Starter',
    price: '$5',
    cadence: '/ month',
    tagline: 'Everything you need to ship personal sites, tools, and interactive web apps.',
    features: [
      'Up to 3 hosted projects',
      '10 live publishes per day',
      'Zero-config static HTML, Vite, React, Astro, Vue & Svelte',
      'Dedicated *.ghostbuild.dev HTTPS & auto cover previews',
      'Full git history, branch previews & 1-click Remix',
    ],
  },
  {
    id: 'pro' as const,
    name: 'Pro',
    price: '$20',
    cadence: '/ month',
    highlighted: true,
    tagline: 'For full-stack apps with isolated databases, file storage, KV, and generous daily shipping.',
    features: [
      'Up to 20 hosted projects',
      '60 live publishes per day',
      'Isolated per-project Database (DB), Storage & KV add-ons',
      'JS/TS server apps via ghostbuild.json + SQL migrations',
      'Isolated runtime secrets & live observability logs',
    ],
  },
] as const;

const FAQ = [
  {
    q: 'Why is GhostBuild $5–$20/mo with no AI credits?',
    a: 'Unlike Replit or Lovable, GhostBuild doesn’t sell a built-in AI or mark up tokens. You build with the Anthropic (Claude), OpenAI (Codex/ChatGPT), or Google (Gemini/Antigravity) subscription you already pay for—and GhostBuild gives your agent one place to save code and ship live.',
  },
  {
    q: 'Do I own my code if I cancel?',
    a: 'Yes, always. Every project is a real git repository you can clone or download as a ZIP anytime—even after canceling.',
  },
  {
    q: 'How do I build and ship projects?',
    a: 'Connect Antigravity, Claude Desktop, or Codex directly to https://ghostbuild.dev/mcp (zero CLI required) — or push with git. GhostBuild builds, ships live on *.ghostbuild.dev, and captures a fresh preview cover automatically.',
  },
  {
    q: 'How are apps isolated from each other?',
    a: 'Every project gets its own deterministic deployment, isolated *.ghostbuild.dev origin, host-only __Host- platform cookies, project-scoped DB/KV/storage resources, and runtime secrets that are never stored in GhostBuild’s database.',
  },
  {
    q: 'Can I upgrade or cancel anytime?',
    a: 'Yes. Switch between Starter and Pro with automatic proration or cancel with one click from Settings → Manage billing.',
  },
] as const;

export function PricingPage({ initialStripeEnabled }: { initialStripeEnabled: boolean }) {
  const { data: session } = authClient.useSession();
  const [billing, setBilling] = useState<BillingStatus | null>(null);
  const [busyPlan, setBusyPlan] = useState<PaidHostingPlan | 'portal' | null>(null);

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

  return (
    <ShowcaseShell>
      <main className="mx-auto grid w-full max-w-5xl gap-12 px-4 py-10 sm:px-6 sm:py-14">
        <header className="mx-auto grid max-w-2xl justify-items-center gap-3 text-center">
          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-400">
            Zero AI markup · Bring your own agent
          </span>
          <h1 className="font-display text-3xl font-bold tracking-tight text-content-primary sm:text-5xl">
            Stop paying twice for AI.
          </h1>
          <p className="text-sm leading-relaxed text-content-secondary sm:text-base">
            Already have a Claude, Codex, or Gemini subscription? Connect your agent via 1-click MCP or git—and pay only
            for fast, isolated hosting.
          </p>
        </header>

        <section aria-label="Hosting plans" className="grid gap-5 md:grid-cols-3">
          {TIERS.map((tier) => {
            const isCurrent =
              (tier.id === 'starter' && billing?.tier === 'starter') ||
              (tier.id === 'pro' && billing?.tier === 'pro') ||
              (tier.id === 'community' && billing?.tier === 'invited');

            return (
              <div
                key={tier.id}
                className={`showcase-card flex flex-col gap-5 p-6 ${
                  'highlighted' in tier && tier.highlighted ? 'border-emerald-500/45 ring-1 ring-emerald-500/20' : ''
                }`}
              >
                <div className="grid gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-display text-lg font-bold text-content-primary">{tier.name}</h2>
                    {isCurrent ? (
                      <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-400">
                        Current plan
                      </span>
                    ) : 'highlighted' in tier && tier.highlighted ? (
                      <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-400">
                        Full-stack
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-baseline gap-1.5">
                    <span className="font-display text-3xl font-bold tracking-tight text-content-primary">
                      {tier.price}
                    </span>
                    <span className="text-xs text-content-tertiary">{tier.cadence}</span>
                  </div>
                  <p className="text-xs leading-relaxed text-content-secondary">{tier.tagline}</p>
                </div>

                <ul className="grid flex-1 gap-2.5 text-xs text-content-secondary">
                  {tier.features.map((feature) => (
                    <li key={feature} className="flex items-start gap-2">
                      <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-emerald-400" aria-hidden />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>

                <div className="pt-2">
                  {tier.id === 'community' ? (
                    session ? (
                      <LinkButton to="/explore" variant="neutral" size="sm" className="w-full justify-center">
                        Explore live apps
                      </LinkButton>
                    ) : (
                      <LinkButton to="/sign-in" variant="neutral" size="sm" className="w-full justify-center">
                        Sign in with Google
                      </LinkButton>
                    )
                  ) : isCurrent ? (
                    <LinkButton to="/settings" variant="neutral" size="sm" className="w-full justify-center">
                      Manage in Settings
                    </LinkButton>
                  ) : !stripeEnabled ? (
                    <div className="grid gap-1.5 text-center">
                      <LinkButton
                        to={session ? '/settings' : '/sign-in'}
                        variant="neutral"
                        size="sm"
                        className="w-full justify-center"
                      >
                        {session ? 'Check plan in Settings' : 'Sign in with Google'}
                      </LinkButton>
                      <span className="text-[11px] text-content-tertiary">
                        Invite-only beta — paid checkout opening soon
                      </span>
                    </div>
                  ) : !session ? (
                    <LinkButton
                      to="/sign-in"
                      variant={'highlighted' in tier && tier.highlighted ? 'primary' : 'neutral'}
                      size="sm"
                      className="w-full justify-center"
                    >
                      {tier.id === 'pro' ? 'Get Pro' : 'Get Starter'}
                    </LinkButton>
                  ) : (
                    <Button
                      size="sm"
                      variant={'highlighted' in tier && tier.highlighted ? 'primary' : 'neutral'}
                      className="w-full justify-center"
                      loading={busyPlan === tier.id}
                      disabled={busyPlan !== null}
                      onClick={() => void startPaid(tier.id)}
                    >
                      {hasActivePaidSub
                        ? tier.id === 'pro'
                          ? 'Upgrade to Pro'
                          : 'Switch plan'
                        : tier.id === 'pro'
                          ? 'Choose Pro'
                          : 'Choose Starter'}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </section>

        <section
          aria-label="Frequently asked questions"
          className="grid gap-5 border-t border-bolt-elements-borderColor pt-10"
        >
          <h2 className="font-display text-xl font-bold tracking-tight text-content-primary">Questions</h2>
          <dl className="grid gap-4 sm:grid-cols-2">
            {FAQ.map((item) => (
              <div key={item.q} className="showcase-card grid gap-1.5 p-5">
                <dt className="text-sm font-semibold text-content-primary">{item.q}</dt>
                <dd className="text-xs leading-relaxed text-content-secondary">{item.a}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-content-tertiary">
            Read our{' '}
            <Link to="/terms" className="underline">
              Terms
            </Link>
            ,{' '}
            <Link to="/privacy" className="underline">
              Privacy
            </Link>
            , and{' '}
            <Link to="/security" className="underline">
              Security
            </Link>{' '}
            policies.
          </p>
        </section>
      </main>
    </ShowcaseShell>
  );
}
