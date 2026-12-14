import { createFileRoute } from '@tanstack/react-router';
import { ShowcaseShell } from '~/components/showcase/ShowcaseShell';
import { LinkButton } from '~/components/ui/LinkButton';
import { createPublicPageHead } from '~/lib/social-meta';

const ROWS = [
  {
    topic: 'AI models',
    bundled: 'Bundled browser agent metered with platform credits',
    ghostbuild: 'Your own Claude, Codex, Gemini, or Antigravity subscription',
  },
  {
    topic: 'Pricing',
    bundled: 'Typically $20-$200+/mo covering AI credits + hosting',
    ghostbuild: '$5/mo Starter or $20/mo Pro for hosting only; no AI markup',
  },
  {
    topic: 'Code & editor',
    bundled: 'Browser IDE or platform-managed workspace',
    ghostbuild: 'Standard git repo + remote MCP server; clone or download ZIP anytime',
  },
  {
    topic: 'Live deploys',
    bundled: 'Hosted inside the builder platform',
    ghostbuild: 'Auto-deploys on push to main; *.ghostbuild.dev HTTPS, branch previews, isolated DB/storage/KV on Pro',
  },
] as const;

export const Route = createFileRoute('/compare')({
  head: () =>
    createPublicPageHead({
      title: 'Compare | GhostBuild',
      description:
        'How GhostBuild compares to built-in AI app builders like Replit, Lovable, Bolt, and v0 when you already pay for Claude, Codex, or Gemini.',
      path: '/compare',
    }),
  component: ComparePage,
});

function ComparePage() {
  return (
    <ShowcaseShell>
      <main className="mx-auto grid w-full max-w-4xl gap-10 px-4 py-10 sm:px-6 sm:py-14">
        <header className="grid max-w-2xl gap-3">
          <h1 className="font-display text-3xl font-medium tracking-[-0.03em] text-content-primary sm:text-4xl">
            Built-in AI builders vs. using your own AI
          </h1>
          <p className="text-sm leading-relaxed text-content-secondary sm:text-base">
            Platforms like Replit, Lovable, Bolt, and v0 bundle an AI assistant with hosting. GhostBuild skips the
            built-in AI so you can keep the Claude, Codex, or Gemini subscription you already pay for.
          </p>
        </header>

        <section aria-label="Comparison" className="showcase-card overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-bolt-elements-borderColor text-content-tertiary">
                <th className="px-4 py-3 font-medium">Area</th>
                <th className="px-4 py-3 font-medium">Built-in AI builders</th>
                <th className="px-4 py-3 font-semibold text-content-primary">GhostBuild</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-bolt-elements-borderColor">
              {ROWS.map((row) => (
                <tr key={row.topic}>
                  <th scope="row" className="px-4 py-3.5 align-top font-medium text-content-primary">
                    {row.topic}
                  </th>
                  <td className="px-4 py-3.5 align-top text-content-secondary">{row.bundled}</td>
                  <td className="px-4 py-3.5 align-top text-content-primary">{row.ghostbuild}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="grid gap-4 sm:grid-cols-2">
          <div className="showcase-card grid gap-2 p-5">
            <h2 className="text-sm font-semibold text-content-primary">When a built-in builder fits better</h2>
            <p className="text-xs leading-relaxed text-content-secondary">
              You do not already pay for an AI coding tool, want everything inside a browser tab, or prefer one combined
              bill for AI usage and hosting.
            </p>
          </div>
          <div className="showcase-card grid gap-2 p-5">
            <h2 className="text-sm font-semibold text-content-primary">When GhostBuild fits better</h2>
            <p className="text-xs leading-relaxed text-content-secondary">
              You already pay for Claude, Codex, or Gemini, prefer working with your own local agent, and want one place
              to save code, share live previews, and ship to production.
            </p>
          </div>
        </section>

        <div className="flex flex-wrap items-center gap-3">
          <LinkButton to="/pricing" variant="primary" size="sm">
            See pricing
          </LinkButton>
          <LinkButton to="/explore" variant="neutral" size="sm">
            Explore live apps
          </LinkButton>
        </div>
      </main>
    </ShowcaseShell>
  );
}
