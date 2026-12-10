import { useStore } from '@nanostores/react';
import { lazy, Suspense, useCallback, useState } from 'react';
import { chatStore, workbenchVisibleStore } from '~/lib/stores/workspaceId';
import { useUserIdOrNullOrLoading } from '~/lib/stores/userId';
import { HamburgerMenuIcon } from '~/components/ui/inline-icons';
import { authClient } from '~/lib/auth-client';
import { BrandLink } from '~/components/BrandLink';
import { LinkButton } from '~/components/ui/LinkButton';
import { classNames } from '~/utils/classNames';

const ProjectMenu = lazy(() => import('./ProjectMenu.client').then((module) => ({ default: module.ProjectMenu })));
const ProjectPresence = lazy(() =>
  import('./ProjectPresence.client').then((module) => ({ default: module.ProjectPresence })),
);
const ProjectDialogs = lazy(() =>
  import('./ProjectDialogs.client').then((module) => ({ default: module.ProjectDialogs })),
);
const HeaderActionButtons = lazy(() =>
  import('./HeaderActionButtons.client').then((module) => ({ default: module.HeaderActionButtons })),
);
const SignedInHeaderControls = lazy(() =>
  import('./SignedInHeaderControls.client').then((module) => ({ default: module.SignedInHeaderControls })),
);

export function Header() {
  const chat = useStore(chatStore);
  const showWorkbench = useStore(workbenchVisibleStore);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [waitingApprovals, setWaitingApprovals] = useState(0);

  const userId = useUserIdOrNullOrLoading();
  const isAuthenticated = userId !== null && userId !== undefined;
  const showSidebarIcon = isAuthenticated;

  const session = authClient.useSession().data;
  const menuLabel = isMenuOpen ? 'Close project menu' : 'Open project menu';
  const closeMenu = useCallback(() => setIsMenuOpen(false), []);

  return (
    <>
      <header
        className="cloudchef-header flex h-(--header-height) items-center overflow-x-auto overflow-y-hidden border-b px-3 py-0.5 sm:px-4"
        data-chat-started={chat.started}
      >
        <div className="z-40 flex shrink-0 items-center gap-3 text-content-primary">
          {showSidebarIcon && (
            <button
              type="button"
              className="cloudchef-header__menu-button relative size-11! sm:size-9!"
              data-hamburger-menu
              aria-label={waitingApprovals > 0 ? `${menuLabel} (${waitingApprovals} waiting for approval)` : menuLabel}
              aria-expanded={isMenuOpen}
              aria-controls="project-sidebar"
              onClick={(e) => {
                e.stopPropagation();
                setIsMenuOpen((open) => !open);
              }}
            >
              <HamburgerMenuIcon aria-hidden />
              {waitingApprovals > 0 ? (
                <span aria-hidden className="absolute right-1.5 top-1.5 size-2 rounded-full bg-accent-500" />
              ) : null}
            </button>
          )}
          <BrandLink
            variant="header"
            className={classNames(
              'flex items-center gap-2 rounded-md text-content-primary no-underline hover:text-content-primary hover:no-underline',
              { 'max-[479px]:hidden': showSidebarIcon && chat.started },
            )}
            nameClassName="cloudchef-brand-name font-display text-lg font-bold leading-none text-content-primary"
          />
          {/* What other people made, a click from anywhere; on a phone, and beside a project's name, the menu has it. */}
          <nav
            aria-label="Discover"
            className={classNames('hidden items-center gap-1', chat.started ? 'lg:flex' : 'sm:flex')}
          >
            <LinkButton variant="subtle" size="xs" to="/explore">
              Explore
            </LinkButton>
          </nav>
        </div>
        <div className="flex min-w-0 flex-1 items-center gap-1 px-2 sm:px-4">
          {chat.started && (
            <Suspense fallback={null}>
              <ProjectMenu />
              <ProjectPresence />
            </Suspense>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {(chat.started || showWorkbench) && (
            <Suspense fallback={null}>
              <HeaderActionButtons />
            </Suspense>
          )}
          {session ? (
            <Suspense fallback={null}>
              <SignedInHeaderControls
                session={session}
                isMenuOpen={isMenuOpen}
                onCloseMenu={closeMenu}
                onWaitingApprovalsChange={setWaitingApprovals}
              />
            </Suspense>
          ) : null}
        </div>
      </header>
      {chat.started && (
        <Suspense fallback={null}>
          <ProjectDialogs />
        </Suspense>
      )}
    </>
  );
}
