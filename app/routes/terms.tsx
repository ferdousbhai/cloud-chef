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
      summary="These terms govern the GhostBuild public beta: storing code, shipping live apps on GhostBuild’s managed infrastructure, and sharing or remixing projects."
    >
      <TrustSection title="Agreement">
        <p>
          GhostBuild is operated by {CLOUDCHEF_OPERATOR.legalName}, a {CLOUDCHEF_OPERATOR.legalForm}. By signing in with
          Google or using GhostBuild, you agree to these Terms and our <Link to="/privacy">Privacy notice</Link>.
        </p>
      </TrustSection>

      <TrustSection title="Your projects and content">
        <p>
          You retain ownership of the code and content you push to GhostBuild. When you mark a project{' '}
          <strong>Public</strong>, you allow anyone to view its page, try its live app, read its code, and create their
          own remix. Only people you explicitly invite can edit your copy.
        </p>
        <p>
          Do not commit secrets, API keys, or `.env` files to repositories; store runtime secrets via GhostBuild
          Settings or <code>ghostbuild secret set</code>.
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
