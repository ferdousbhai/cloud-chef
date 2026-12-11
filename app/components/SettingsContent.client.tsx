import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { ArrowLeftIcon, AvatarIcon, IdCardIcon, LockClosedIcon } from '~/components/ui/inline-icons';
import { ProfileCard } from '~/components/settings/ProfileCard';
import { AppearanceCard } from '~/components/settings/AppearanceCard';
import { LazyToaster } from '~/components/ui/LazyToaster';
import { LinkButton } from '~/components/ui/LinkButton';
import { BrandLink } from '~/components/BrandLink';
import { CloudflareCard } from '~/components/settings/CloudflareCard.client';
import { AiAccountCard } from '~/components/settings/AiAccountCard.client';
import { AccountDataCard } from '~/components/settings/AccountDataCard.client';
import { CommandLineCard } from '~/components/settings/CommandLineCard.client';
import { OrganizationsCard } from '~/components/settings/OrganizationsCard.client';
import { TrustFooter } from '~/components/trust/TrustLinks';
import { classNames } from '~/utils/classNames';

type Tab = 'account' | 'teams' | 'data';

const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'account', label: 'Account', icon: <IdCardIcon aria-hidden /> },
  { id: 'teams', label: 'People', icon: <AvatarIcon aria-hidden /> },
  { id: 'data', label: 'Privacy & data', icon: <LockClosedIcon aria-hidden /> },
];

/** The tab a link into Settings names, by its tab or by a card's id (links made before the tabs). */
const TAB_FOR_HASH = {
  account: 'account',
  profile: 'account',
  cloudflare: 'account',
  ai: 'account',
  'command-line': 'account',
  appearance: 'account',
  teams: 'teams',
  organizations: 'teams',
  data: 'data',
  'your-data': 'data',
} satisfies Record<string, Tab>;

/** The tab the address names; Settings renders in the browser only, so the address is there. */
function tabFromLocation(): Tab | null {
  const hash = window.location.hash.replace(/^#/, '');
  const hashTab = Object.entries(TAB_FOR_HASH).find(([linked]) => linked === hash)?.[1];
  if (hashTab) {
    return hashTab;
  }
  return new URL(window.location.href).searchParams.has('github_message') ? 'teams' : null;
}

export function SettingsContent({ authorizationError }: { authorizationError?: string | null }) {
  const [tab, setTab] = useState<Tab>(() => tabFromLocation() ?? 'account');
  const routerHash = useRouterState({ select: (state) => state.location.hash });
  const tabRefs = useRef(new Map<Tab, HTMLButtonElement>());

  useEffect(() => {
    const follow = () => {
      const linked = tabFromLocation();
      if (linked) {
        setTab(linked);
      }
    };
    follow();
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, [routerHash]);

  const choose = (next: Tab, focus = false) => {
    setTab(next);
    const url = new URL(window.location.href);
    url.hash = next;
    window.history.replaceState(window.history.state, '', url);
    if (focus) {
      tabRefs.current.get(next)?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const index = TABS.findIndex(({ id }) => id === tab);
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    const target =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? TABS.length - 1
          : step
            ? (index + step + TABS.length) % TABS.length
            : null;
    if (target !== null) {
      event.preventDefault();
      choose(TABS[target].id, true);
    }
  };

  const panel = (id: Tab, children: ReactNode) => (
    <div
      id={`settings-panel-${id}`}
      role="tabpanel"
      aria-labelledby={`settings-tab-${id}`}
      hidden={tab !== id}
      className={tab === id ? 'grid min-w-0 content-start gap-3' : undefined}
    >
      {children}
    </div>
  );

  return (
    <div className="app-page-shell">
      <div className="app-page-container settings-container">
        <nav className="app-page-nav mb-6!" aria-label="Settings navigation">
          <BrandLink />
          <LinkButton to="/" variant="neutral" size="sm" icon={<ArrowLeftIcon aria-hidden />}>
            <span className="sm:hidden">Home</span>
            <span className="hidden sm:inline">Back to home</span>
          </LinkButton>
        </nav>

        <div className="settings-layout">
          <div className="settings-sidebar">
            <h1 className="settings-title">Settings</h1>
            <div role="tablist" aria-label="Settings" className="settings-tabs" onKeyDown={onKeyDown}>
              {TABS.map(({ id, label, icon }) => (
                <button
                  key={id}
                  ref={(element) => {
                    if (element) {
                      tabRefs.current.set(id, element);
                    }
                  }}
                  type="button"
                  role="tab"
                  id={`settings-tab-${id}`}
                  aria-selected={tab === id}
                  aria-controls={`settings-panel-${id}`}
                  tabIndex={tab === id ? 0 : -1}
                  className={classNames('settings-tab', tab === id ? 'settings-tab--active' : '')}
                  onClick={() => choose(id)}
                >
                  {icon}
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="min-w-0">
            {panel(
              'account',
              <>
                <ProfileCard />
                <CloudflareCard initialError={authorizationError} />
                <AiAccountCard />
                <CommandLineCard />
                <AppearanceCard />
              </>,
            )}
            {panel('teams', <OrganizationsCard />)}
            {panel('data', <AccountDataCard />)}
          </div>
        </div>
      </div>
      <TrustFooter className="mt-4" />
      <LazyToaster />
    </div>
  );
}
