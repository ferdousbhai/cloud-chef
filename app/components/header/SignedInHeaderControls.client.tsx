import { BellIcon, ExitIcon, GearIcon, PersonIcon, RocketIcon } from '~/components/ui/inline-icons';
import { useNavigate } from '@tanstack/react-router';
import { Menu as MenuComponent, MenuItem as MenuItemComponent, MenuSeparator } from '@ui/Menu';
import { ChooseUsernamePrompt } from '~/components/settings/UsernameForm';
import type { CloudflareAuthSession } from '~/lib/.server/auth';
import { logOut } from '~/lib/account-actions.client';
import { useUnreadNotifications } from '~/lib/showcase-api';

/**
 * Signed-in header chrome (account menu and username prompt).
 */
export function SignedInHeaderControls({ session }: { session: CloudflareAuthSession }) {
  const navigate = useNavigate();
  const { user } = session;
  const unread = useUnreadNotifications(true);
  const username = user.username ?? null;

  return (
    <>
      <MenuComponent
        buttonProps={{
          variant: 'neutral',
          title: unread > 0 ? `Account (${unread} new notifications)` : 'Account',
          inline: true,
          className: 'relative !size-10 !min-h-10 sm:!size-9 sm:!min-h-9 rounded-full !p-0.5',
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
          <div className="truncate">{username ? `@${username}` : user.email}</div>
        </div>
        <MenuSeparator />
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
    </>
  );
}

function ProfileAvatar({ avatar, username }: { avatar?: string | null; username?: string | null }) {
  return avatar ? (
    <img
      src={avatar}
      alt={username ? `${username} profile` : 'User profile'}
      className="size-full rounded-full object-cover"
      loading="eager"
      decoding="sync"
    />
  ) : (
    <PersonIcon className="size-5 text-content-secondary" />
  );
}
