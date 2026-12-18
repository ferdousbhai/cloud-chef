import { createFileRoute } from '@tanstack/react-router';
import { authClient } from '~/lib/auth-client';
import { ClientSettingsContent } from '~/components/ClientRouteComponents';
import { createPrivatePageHead } from '~/lib/social-meta';
import { Loading } from '~/components/Loading';
import { SignInPrompt } from '~/components/SignInPrompt';
import settingsStyles from '~/styles/settings.css?url';

export const Route = createFileRoute('/settings')({
  head: () =>
    createPrivatePageHead(
      'Settings | GhostBuild',
      'Manage your GhostBuild profile, hosting plan, and connected AI apps.',
      [settingsStyles],
    ),
  component: Settings,
});

function Settings() {
  const { data: session, isPending } = authClient.useSession();
  if (isPending) {
    return <Loading message="Loading…" />;
  }
  if (!session) {
    return <SignInPrompt title="Sign in to open settings." />;
  }
  return <ClientSettingsContent />;
}
