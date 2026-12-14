import { useState } from 'react';
import { Button } from '@ui/Button';
import { CheckIcon, CopyIcon } from '~/components/ui/inline-icons';
import { classNames } from '~/utils/classNames';

type DesktopAppId = 'antigravity' | 'claude' | 'codex';

type DesktopAppConfig = {
  id: DesktopAppId;
  label: string;
  fileHint: string | null;
  snippetLabel: string;
  snippet: (mcpUrl: string) => string;
  step: string;
};

const DESKTOP_APPS: readonly DesktopAppConfig[] = [
  {
    id: 'antigravity',
    label: 'Antigravity',
    fileHint: '~/.gemini/config/mcp_config.json',
    snippetLabel: 'Antigravity MCP config',
    snippet: (mcpUrl) =>
      JSON.stringify(
        {
          mcpServers: {
            ghostbuild: {
              url: mcpUrl,
            },
          },
        },
        null,
        2,
      ),
    step: 'Add to ~/.gemini/config/mcp_config.json, open MCP Servers in Antigravity, and click Authenticate.',
  },
  {
    id: 'claude',
    label: 'Claude Desktop',
    fileHint: null,
    snippetLabel: 'Claude Desktop MCP server URL',
    snippet: (mcpUrl) => mcpUrl,
    step: 'Settings → Connectors → Add custom connector → paste this URL → click Connect.',
  },
  {
    id: 'codex',
    label: 'Codex Desktop',
    fileHint: '~/.codex/config.toml',
    snippetLabel: 'Codex MCP config',
    snippet: (mcpUrl) => `[mcp_servers.ghostbuild]\nurl = "${mcpUrl}"`,
    step: 'Add to ~/.codex/config.toml, then sign in under Settings → MCP Servers (or run codex mcp login ghostbuild).',
  },
] as const;

/**
 * First-class remote MCP setup snippets for Antigravity Desktop, Claude Desktop, and Codex Desktop.
 * Uses GhostBuild's OAuth 2.1 endpoint (`https://ghostbuild.dev/mcp`) — zero CLI or manual tokens needed.
 */
export function McpSetupCard({ origin }: { origin?: string }) {
  const [selected, setSelected] = useState<DesktopAppId>('antigravity');
  const [copiedId, setCopiedId] = useState<DesktopAppId | null>(null);
  const [failed, setFailed] = useState(false);

  const resolvedOrigin = (
    origin ?? ('window' in globalThis ? window.location.origin : 'https://ghostbuild.dev')
  ).replace(/\/$/, '');
  const mcpUrl = `${resolvedOrigin}/mcp`;
  const app = DESKTOP_APPS.find((item) => item.id === selected) ?? DESKTOP_APPS[0]!;
  const snippet = app.snippet(mcpUrl);
  const copied = copiedId === app.id;

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setFailed(false);
      setCopiedId(app.id);
      window.setTimeout(() => setCopiedId((current) => (current === app.id ? null : current)), 2_000);
    } catch {
      setFailed(true);
    }
  };

  return (
    <div className="grid gap-2.5 rounded-xl border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="Choose desktop app" className="flex flex-wrap gap-1.5">
          {DESKTOP_APPS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected === item.id}
              onClick={() => setSelected(item.id)}
              className={classNames(
                'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                selected === item.id
                  ? 'border-content-primary bg-content-primary text-bolt-elements-background-depth-1'
                  : 'border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-content-secondary hover:text-content-primary',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
        {app.fileHint ? <code className="font-mono text-[11px] text-content-tertiary">{app.fileHint}</code> : null}
      </div>

      <div className="flex min-w-0 items-start gap-2">
        <pre
          aria-label={app.snippetLabel}
          className="min-w-0 flex-1 overflow-x-auto rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-2.5 font-mono text-xs leading-relaxed text-content-primary select-all"
        >
          <code>{snippet}</code>
        </pre>
        <Button
          size="xs"
          variant="neutral"
          icon={copied ? <CheckIcon /> : <CopyIcon />}
          aria-label={`${copied ? 'Copied' : 'Copy'} ${app.snippetLabel}`}
          onClick={() => void copySnippet()}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>

      <p className="text-content-secondary">{app.step}</p>
      {failed ? (
        <p role="alert" className="text-content-error">
          Could not copy to clipboard.
        </p>
      ) : null}
    </div>
  );
}
