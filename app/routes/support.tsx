import { createFileRoute, Link } from '@tanstack/react-router';
import { McpSetupCard } from '~/components/projects/McpSetupCard';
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
      summary="Need help with your account, an app, privacy, or abuse? Open a support request below. Everything posted there is public, so don’t share anything private."
    >
      <TrustSection title="Open a support request">
        <p>
          <a className="trust-page__cta" href={CLOUDCHEF_SUPPORT_URL}>
            Create a support request
          </a>
        </p>
        <p>Before posting, remove:</p>
        <ul>
          <li>personal info and ID documents</li>
          <li>private prompts and app files</li>
          <li>passwords, API keys, and access tokens</li>
        </ul>
        <TrustPairs items={[{ term: 'Acknowledgement', detail: 'Within two weekdays' }]} />
        <p>{TRUST_RESPONSE_CAVEAT} Acknowledgement is not resolution.</p>
      </TrustSection>
      <TrustSection title="Account and privacy requests">
        <p>
          Post only the request type and your GhostBuild <code>@username</code>. Statutory deadlines govern
          privacy-rights requests whatever the target above says.
        </p>
      </TrustSection>
      <TrustSection title="Report abuse">
        <p>
          Use the report menu on any public project, or open a support request with the project link and a brief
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
      <TrustSection title="Connect your AI app">
        <span id="connect-your-ai-app-mcp" aria-hidden="true" />
        <McpSetupCard origin="https://ghostbuild.dev" />
        <details>
          <summary>Technical details for developers</summary>
          <p>
            Connect any Streamable HTTP MCP client to <code>https://ghostbuild.dev/mcp</code> (OAuth 2.1 + PKCE with
            rotating refresh tokens; CORS and <code>chrome-extension://</code> callbacks enabled).
          </p>
          <ul>
            <li>
              <strong>Claude Code:</strong>{' '}
              <code>claude mcp add --transport http ghostbuild https://ghostbuild.dev/mcp</code>
            </li>
            <li>
              <strong>Codex CLI:</strong> <code>codex mcp add ghostbuild --url https://ghostbuild.dev/mcp</code>
            </li>
            <li>
              <strong>Antigravity:</strong> add{' '}
              <code>{`{ "mcpServers": { "ghostbuild": { "url": "https://ghostbuild.dev/mcp" } } }`}</code> to{' '}
              <code>~/.gemini/config/mcp_config.json</code>.
            </li>
          </ul>
          <p>
            Directories:{' '}
            <a href="https://claude.ai/directory/ghostbuild" rel="noreferrer" target="_blank">
              Claude Connectors
            </a>
            ,{' '}
            <a href="https://glama.ai/mcp/connectors/dev.ghostbuild/mcp" rel="noreferrer" target="_blank">
              Glama
            </a>
            , and the{' '}
            <a
              href="https://registry.modelcontextprotocol.io/v0.1/servers?search=ghostbuild"
              rel="noreferrer"
              target="_blank"
            >
              Official MCP Registry
            </a>
            .
          </p>
        </details>
      </TrustSection>
    </TrustPage>
  );
}
