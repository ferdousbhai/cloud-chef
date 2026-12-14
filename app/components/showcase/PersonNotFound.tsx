import { LinkButton } from '~/components/ui/LinkButton';
import { useViewer } from '~/lib/showcase-api';
import { ShowcaseNotice } from './ShowcaseShell';

/**
 * `/<username>` when nobody by that name has any public project yet.
 */
export function PersonNotFound({ username }: { username: string }) {
  const { viewer } = useViewer([]);
  if (viewer?.signedIn && viewer.me.username === username) {
    return (
      <ShowcaseNotice title="Your profile">
        <p>Your public profile appears here as soon as you make a project public.</p>
        <p>
          <LinkButton to="/" variant="neutral">
            Your projects
          </LinkButton>
        </p>
      </ShowcaseNotice>
    );
  }
  return (
    <ShowcaseNotice title="This page does not exist.">
      <p>
        <LinkButton to="/" variant="neutral">
          Back to GhostBuild
        </LinkButton>
      </p>
    </ShowcaseNotice>
  );
}
