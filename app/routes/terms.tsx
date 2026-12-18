import { createFileRoute, Link } from '@tanstack/react-router';
import { TrustPage, TrustSection } from '~/components/trust/TrustPage';
import { CLOUDCHEF_OPERATOR, TRUST_PAGE_HEADINGS, createPublicBetaTrustPageHead } from '~/lib/trust';

export const Route = createFileRoute('/terms')({
  head: () =>
    createPublicBetaTrustPageHead({
      title: 'Terms | GhostBuild',
      description: 'Public-beta terms for using GhostBuild.',
      path: '/terms',
    }),
  component: TermsPage,
});

function TermsPage() {
  return (
    <TrustPage
      title={TRUST_PAGE_HEADINGS.terms}
      summary="These terms cover the GhostBuild public beta: saving projects, publishing live apps on GhostBuild hosting, and sharing or remixing projects."
    >
      <TrustSection title="Agreement">
        <p>
          GhostBuild is operated by {CLOUDCHEF_OPERATOR.legalName}, a {CLOUDCHEF_OPERATOR.legalForm}. By signing in with
          Google or using GhostBuild, you agree to these Terms and our <Link to="/privacy">Privacy notice</Link>.
        </p>
      </TrustSection>

      <TrustSection title="Your projects and content">
        <p>
          You keep ownership of the projects and files you save on GhostBuild. When you mark a project{' '}
          <strong>Public</strong>, anyone can view its page, try its live app, see its files, and make their own remix.
          Only people you explicitly invite can edit yours.
        </p>
        <p>
          Do not save passwords, API keys, or <code>.env</code> files in your project files; store secrets in GhostBuild
          Settings.
        </p>
      </TrustSection>

      <TrustSection title="Acceptable use">
        <p>You may not use GhostBuild or its managed hosting to:</p>
        <ul>
          <li>host malware, phishing pages, credential harvesters, or deceptive impersonation sites</li>
          <li>attempt to access another user’s private projects, databases, storage, or runtime resources</li>
          <li>run cryptominers, denial-of-service tools, or abusive automated traffic</li>
          <li>violate applicable laws or infringe intellectual property rights</li>
        </ul>
        <p>
          GhostBuild may suspend, unpublish, or remove projects or accounts that violate these Terms or pose a security
          or safety risk.
        </p>
      </TrustSection>

      <TrustSection title="Public beta disclaimer">
        <p>
          GhostBuild is public-beta software provided on an “as is” and “as available” basis without warranties of
          uptime or fitness for a particular purpose. To the fullest extent permitted by law,{' '}
          {CLOUDCHEF_OPERATOR.legalName} is not liable for indirect, incidental, or consequential damages arising from
          your use of the service.
        </p>
      </TrustSection>
    </TrustPage>
  );
}
