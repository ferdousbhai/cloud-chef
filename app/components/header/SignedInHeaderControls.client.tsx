import { BellIcon, ExitIcon, GearIcon, PersonIcon, RocketIcon } from '~/components/ui/inline-icons';
import { useNavigate } from '@tanstack/react-router';
import { lazy, Suspense } from 'react';
import { Menu as MenuComponent, MenuItem as MenuItemComponent, MenuSeparator } from '@ui/Menu';
import { ChooseUsernamePrompt } from '~/components/settings/UsernameForm';
import type { CloudflareAuthSession } from '~/lib/.server/auth';
import { logOut } from '~/lib/account-actions.client';
import { useUnreadNotifications } from '~/lib/showcase-api';

const WaitingCopies = lazy(() =>
  import('~/components/showcase/WaitingCopies.client').then((module) => ({ default: module.WaitingCopies })),
);

/**
 * Signed-in header chrome (account menu, username prompt, and waiting copies). Loaded lazily only once a
 * session exists so signed-out landing and showcase pages ship none of Radix DropdownMenu/Dialog.
 */
export function SignedInHeaderControls({ session }: { session: CloudflareAuthSession }) {
  const navigate = useNavigate();
  const { user, context, contexts } = session;
  const hasOwnCloudflare = contexts.some((option) => option.personal);
  const unread = useUnreadNotifications(true);
  const username = user.username ?? null;

  return (
    <>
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
        {hasOwnCloudflare ? null : (
          <MenuItemComponent action={() => void navigate({ to: '/sign-in' })}>
            <RocketIcon className="text-content-secondary" />
            {context ? 'Connect your Cloudflare' : 'Connect Cloudflare'}
          </MenuItemComponent>
        )}
        {username ? (
          <MenuItemComponent action={() => void navigate({ to: '/$username', params: { username } })}>
            <PersonIcon className="text-content-secondary" />
            Your profile
          </MenuItemComponent>
        ) : null}
        <MenuItemComponent action={() => void navigate({ to: '/' })}>
          <RocketIcon className="text-content-secondary" />
          My projects
        </MenuItemComponent>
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
