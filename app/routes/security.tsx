import { createFileRoute, Link } from '@tanstack/react-router';
import { TrustPage, TrustPairs, TrustSection } from '~/components/trust/TrustPage';
import {
  CLOUDCHEF_SECURITY_URL,
  TRUST_EMERGENCY_PAIR,
  TRUST_PAGE_HEADINGS,
  TRUST_RESPONSE_CAVEAT,
  createPublicBetaTrustPageHead,
} from '~/lib/trust';

export const Route = createFileRoute('/security')({
  head: () =>
    createPublicBetaTrustPageHead({
      title: 'Security | GhostBuild',
      description: 'Privately report a GhostBuild vulnerability.',
      path: '/security',
    }),
  component: SecurityPage,
});

function SecurityPage() {
  return (
    <TrustPage
      title={TRUST_PAGE_HEADINGS.security}
      summary="Report a suspected vulnerability through GitHub private vulnerability reporting. Never put exploit details in a public support or bug issue."
    >
      <TrustSection title="Report privately">
        <p>
          <a className="trust-page__cta" href={CLOUDCHEF_SECURITY_URL}>
            Report a vulnerability privately
          </a>
        </p>
        <p>Include:</p>
        <ul>
          <li>the affected component</li>
          <li>the impact</li>
          <li>reproduction steps or a proof of concept</li>
          <li>a suggested mitigation, if you have one</li>
        </ul>
        <p>Remove credentials, personal data, and third-party secrets.</p>
      </TrustSection>
      <TrustSection title="Response and disclosure">
        <TrustPairs
          items={[
            { term: 'Acknowledgement', detail: 'Within one weekday' },
            { term: 'Initial triage update', detail: 'Within three weekdays' },
          ]}
        />
        <p>
          {TRUST_RESPONSE_CAVEAT} No fix date is promised. Coordinate public disclosure after affected users can be
          protected and a fix is available.
        </p>
      </TrustSection>
      <TrustSection title="Scope">
        <TrustPairs
          items={[
            { term: 'Covered', detail: 'GhostBuild’s code repository and the service at ghostbuild.dev.' },
            {
              term: 'Not covered',
              detail:
                'Testing upstream infrastructure providers, GitHub, Google, or other third-party systems is not authorized.',
            },
          ]}
        />
        <p>Test only accounts and projects you control. Do not:</p>
        <ul>
          <li>access, retain, or alter another person’s data or projects</li>
          <li>disrupt service</li>
          <li>use social engineering</li>
          <li>create avoidable privacy, safety, or financial harm</li>
        </ul>
        <p>Stop and report if you encounter sensitive data.</p>
      </TrustSection>
      <TrustSection title="Not an incident channel">
        <p>
          Contain exposed credentials immediately by removing connected apps or tokens in Settings and rotating app
          secrets.
        </p>
        <TrustPairs
          items={[
            TRUST_EMERGENCY_PAIR,
            { term: 'Everything else about GhostBuild', detail: <Link to="/support">Support</Link> },
          ]}
        />
      </TrustSection>
    </TrustPage>
  );
}
