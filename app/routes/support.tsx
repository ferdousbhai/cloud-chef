import { createFileRoute, Link } from '@tanstack/react-router';
import { TrustPage, TrustPairs, TrustSection } from '~/components/trust/TrustPage';
import {
  CLOUDCHEF_SUPPORT_URL,
  TRUST_EMERGENCY_PAIR,
  TRUST_PAGE_HEADINGS,
  TRUST_RESPONSE_CAVEAT,
  createPublicBetaTrustPageHead,
} from '~/lib/trust';

export const Route = createFileRoute('/support')({
  head: () =>
    createPublicBetaTrustPageHead({
      title: 'Support | GhostBuild',
      description: 'Get product, account, and privacy help for GhostBuild.',
      path: '/support',
    }),
  component: SupportPage,
});

function SupportPage() {
  return (
    <TrustPage
      title={TRUST_PAGE_HEADINGS.support}
      summary="One public GitHub form handles product, sign-in, privacy, and abuse requests. Everyone can read it, so post nothing you would not publish."
    >
      <TrustSection title="Open a support request">
        <p>
          <a className="trust-page__cta" href={CLOUDCHEF_SUPPORT_URL}>
            Create a GitHub support request
          </a>
        </p>
        <p>Before posting, remove:</p>
        <ul>
          <li>personal data and identity documents</li>
          <li>private prompts and source code</li>
          <li>tokens and credentials</li>
        </ul>
        <TrustPairs items={[{ term: 'Acknowledgement', detail: 'Within two weekdays' }]} />
        <p>{TRUST_RESPONSE_CAVEAT} Acknowledgement is not resolution.</p>
      </TrustSection>
      <TrustSection title="Account and privacy requests">
        <p>
          Post only the request type and your GitHub handle. Statutory deadlines govern privacy-rights requests whatever
          the target above says.
        </p>
      </TrustSection>
      <TrustSection title="Report abuse">
        <p>
          Use the in-app report menu on any public project, or open a support request with the project URL and a brief
          description of the prohibited use under the <Link to="/terms">Terms</Link>.
        </p>
      </TrustSection>
      <TrustSection title="Not an emergency channel">
        <TrustPairs
          items={[
            TRUST_EMERGENCY_PAIR,
            {
              term: 'A vulnerability in GhostBuild',
              detail: (
                <>
                  <Link to="/security">Security</Link>, so exploit details stay out of a public issue
                </>
              ),
            },
          ]}
        />
      </TrustSection>
    </TrustPage>
  );
}
