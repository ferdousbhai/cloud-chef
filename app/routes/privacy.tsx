import { createFileRoute, Link } from '@tanstack/react-router';
import { TrustPage, TrustPairs, TrustSection } from '~/components/trust/TrustPage';
import { CLOUDCHEF_OPERATOR, TRUST_PAGE_HEADINGS, createPublicBetaTrustPageHead } from '~/lib/trust';

export const Route = createFileRoute('/privacy')({
  head: () =>
    createPublicBetaTrustPageHead({
      title: 'Privacy | GhostBuild',
      description: 'How GhostBuild handles your Google sign-in, project code, live apps, and account data.',
      path: '/privacy',
    }),
  component: PrivacyPage,
});

function PrivacyPage() {
  return (
    <TrustPage
      title={TRUST_PAGE_HEADINGS.privacy}
      summary="GhostBuild is operated by SummonGhost, Inc. You sign in with Google, build locally with your AI coding agents, and store and host your projects on GhostBuild’s managed infrastructure."
    >
      <TrustSection title="Operator">
        <TrustPairs
          items={[
            { term: 'Operator', detail: `${CLOUDCHEF_OPERATOR.legalName} (${CLOUDCHEF_OPERATOR.legalForm})` },
            { term: 'Correspondence', detail: CLOUDCHEF_OPERATOR.correspondenceAddress },
          ]}
        />
      </TrustSection>

      <TrustSection title="What GhostBuild stores">
        <ul>
          <li>
            <strong>Google account profile:</strong> your Google subject ID, verified email address, display name,
            profile image URL, and the GhostBuild `@username` and bio you choose.
          </li>
          <li>
            <strong>Sessions &amp; CLI tokens:</strong> hashed session cookies and hashed personal command-line tokens
            for your local git and AI tools.
          </li>
          <li>
            <strong>Projects &amp; deployments:</strong> git repositories, commit history, build logs, live deployment
            metadata, environment secret names (secret values are passed straight to isolated runtime storage and never
            stored in GhostBuild’s control-plane database), collaborator shares, and comment threads.
          </li>
          <li>
            <strong>Optional GitHub imports:</strong> when you choose to import from GitHub, installation metadata used
            for one-time repository import.
          </li>
        </ul>
      </TrustSection>

      <TrustSection title="Infrastructure and sub-processors">
        <p>
          GhostBuild runs its platform and hosts user repositories, builds, and live applications on managed cloud
          infrastructure (such as Cloudflare and Google Cloud) under strict per-project isolation. User-deployed apps
          are served on isolated origins under <code>*.ghostbuild.dev</code> with host-only session cookies.
        </p>
        <p>
          Payments and subscriptions are processed by Stripe. On <code>ghostbuild.dev</code> itself (never inside
          user-hosted apps), GhostBuild may load Google Ads conversion measurement (<code>gtag.js</code>) to attribute
          sign-ups and paid subscriptions from search ads.
        </p>
      </TrustSection>

      <TrustSection title="Your controls">
        <p>
          From <Link to="/settings">Settings → Privacy &amp; data</Link>, you can download a JSON copy of your account
          record or permanently delete your GhostBuild account after a fresh Google sign-in. You can download any
          project’s source code anytime via <strong>Download ZIP</strong> or <code>git clone</code>.
        </p>
        <p>
          For privacy questions or deletion help, contact <Link to="/support">Support</Link>.
        </p>
      </TrustSection>
    </TrustPage>
  );
}
