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
      summary="GhostBuild is operated by SummonGhost, Inc. Sign in with Google, build with your own AI app, and host your projects on GhostBuild."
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
            profile image URL, and the GhostBuild <code>@username</code> and bio you choose.
          </li>
          <li>
            <strong>Sessions &amp; connected apps:</strong> hashed session cookies and hashed access tokens for your
            connected AI apps and developer tools.
          </li>
          <li>
            <strong>Projects &amp; live apps:</strong> your project files, version history, build logs, live site
            details, secret names (secret values are passed straight to isolated runtime storage and never stored in
            GhostBuild’s control-plane database), collaborator shares, and comment threads.
          </li>
          <li>
            <strong>Optional GitHub imports:</strong> when you choose to import from GitHub, installation metadata used
            for one-time repository import.
          </li>
          <li>
            <strong>First-party product analytics:</strong> privacy-preserving page views and button clicks on{' '}
            <code>ghostbuild.dev</code> (without third-party trackers, advertising cookies, IP addresses, or raw browser
            fingerprints), kept for up to 90 days to improve onboarding and reliability.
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
          From <Link to="/settings">Settings → Your data</Link>, you can download a copy of your account record or
          permanently delete your GhostBuild account after a fresh Google sign-in. You can download any project’s files
          anytime via <strong>Download ZIP</strong>.
        </p>
        <p>
          For privacy questions or deletion help, contact <Link to="/support">Support</Link>.
        </p>
      </TrustSection>
    </TrustPage>
  );
}
