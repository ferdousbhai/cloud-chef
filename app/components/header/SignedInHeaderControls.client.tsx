import { BellIcon, ExitIcon, GearIcon, PersonIcon, RocketIcon } from '@radix-ui/react-icons';
import { useNavigate } from '@tanstack/react-router';
import { lazy, Suspense, useEffect } from 'react';
import { Menu as MenuComponent, MenuItem as MenuItemComponent, MenuSeparator } from '@ui/Menu';
import { LinkButton } from '~/components/ui/LinkButton';
import { ChooseUsernamePrompt } from '~/components/settings/UsernameForm';
import type { CloudflareAuthSession } from '~/lib/.server/auth';
import { logOut } from '~/lib/account-actions.client';
import { useWaitingApprovals } from '~/lib/cloudflare/approvals.client';
import { useUnreadNotifications } from '~/lib/showcase-api';
import { useWebMcpTools } from '~/lib/webmcp.client';
import { workspaceName } from '~/lib/workspace-name';

const SidebarMenu = lazy(() => import('~/components/sidebar/Menu.client').then((module) => ({ default: module.Menu })));
const WaitingCopies = lazy(() =>
  import('~/components/showcase/WaitingCopies.client').then((module) => ({ default: module.WaitingCopies })),
);

/**
 * Signed-in header chrome (account menu, approval badge, sidebar drawer, username prompt, WebMCP registration, and
 * waiting copies). Loaded lazily only once a session exists so signed-out landing and showcase pages ship none of
 * Radix DropdownMenu/Dialog, approvals, or showcase API clients.
 */
export function SignedInHeaderControls({
  session,
  isMenuOpen,
  onCloseMenu,
  onWaitingApprovalsChange,
}: {
  session: CloudflareAuthSession;
  isMenuOpen: boolean;
  onCloseMenu: () => void;
  onWaitingApprovalsChange: (count: number) => void;
}) {
  const navigate = useNavigate();
  const { user, context, contexts } = session;
  const teamAdmin = contexts.some((item) => item.role === 'admin' && !item.solo);
  const waitingApprovals = useWaitingApprovals(teamAdmin);
  useEffect(() => {
    onWaitingApprovalsChange(waitingApprovals);
  }, [onWaitingApprovalsChange, waitingApprovals]);

  useWebMcpTools(
    context
      ? {
          account: workspaceName(context),
          mayStartProjects: context.draftsAllowed,
        }
      : null,
  );
  const unread = useUnreadNotifications(true);
  const username = user.username ?? null;

  return (
    <>
      {waitingApprovals > 0 ? (
        // Only while something waits for them: a change someone on their projects asked for.
        <LinkButton variant="neutral" size="xs" to="/approvals" className="shrink-0">
          {waitingApprovals} to approve
        </LinkButton>
      ) : null}
      <MenuComponent
        buttonProps={{
          variant: 'neutral',
          title: unread > 0 ? `Account (${unread} new notifications)` : 'Account',
          inline: true,
          className: 'relative !size-11 !min-h-11 sm:!size-9 sm:!min-h-9 rounded !p-1',
          icon: (
            <>
              <ProfileAvatar avatar={user.image} username={user.name} />
              {unread > 0 ? (
                <span
                  aria-hidden
                  className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full bg-[rgb(225,48,88)] ring-2 ring-(--cc-background-primary)"
                />
              ) : null}
            </>
          ),
        }}
      >
        <div className="px-3 py-2 text-xs text-content-secondary">
          <div className="truncate font-semibold text-content-primary">{user.name}</div>
          <div className="truncate">{user.email}</div>
        </div>
        <MenuSeparator />
        {context ? null : (
          // Signed in with nowhere to build yet: the one quiet place that says so, gone once chosen.
          <MenuItemComponent action={() => void navigate({ to: '/sign-in' })}>
            <RocketIcon className="text-content-secondary" />
            Choose where to build
          </MenuItemComponent>
        )}
        {username ? (
          <MenuItemComponent action={() => void navigate({ to: '/$username', params: { username } })}>
            <PersonIcon className="text-content-secondary" />
            Your page
          </MenuItemComponent>
        ) : null}
        <MenuItemComponent action={() => void navigate({ to: '/notifications' })}>
          <BellIcon className="text-content-secondary" />
          {unread > 0 ? `Notifications (${unread})` : 'Notifications'}
        </MenuItemComponent>
        <MenuItemComponent action={() => void navigate({ to: '/settings' })}>
          <GearIcon className="text-content-secondary" />
          Settings
        </MenuItemComponent>
        <MenuItemComponent action={() => void logOut()}>
          <ExitIcon className="text-content-secondary" />
          Log out
        </MenuItemComponent>
      </MenuComponent>
      {isMenuOpen && (
        <Suspense fallback={null}>
          <SidebarMenu isOpen waitingApprovals={waitingApprovals} onClose={onCloseMenu} />
        </Suspense>
      )}
      <ChooseUsernamePrompt />
      {context ? (
        <Suspense fallback={null}>
          <WaitingCopies />
        </Suspense>
      ) : null}
    </>
  );
}

function ProfileAvatar({ avatar, username }: { avatar?: string | null; username?: string | null }) {
  return avatar ? (
    <img
      src={avatar}
      alt={username ? `${username} profile` : 'User profile'}
      className="size-full rounded object-cover"
      loading="eager"
      decoding="sync"
    />
  ) : (
    <PersonIcon className="size-5 text-content-secondary" />
  );
}
