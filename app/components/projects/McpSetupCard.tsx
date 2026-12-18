import { useState } from 'react';
import { Button } from '@ui/Button';
import { CheckIcon, CopyIcon } from '~/components/ui/inline-icons';
import { classNames } from '~/utils/classNames';

type McpClientId = 'gemini' | 'claude' | 'antigravity' | 'codex' | 'chrome';

type McpClientConfig = {
  id: McpClientId;
  label: string;
  fileHint: string | null;
  snippetLabel: string;
  snippet: (mcpUrl: string) => string;
  step: (mcpUrl: string) => string;
};

const MCP_CLIENTS: readonly McpClientConfig[] = [
  {
    id: 'gemini',
    label: 'Gemini',
    fileHint: 'Web + Android/iOS',
    snippetLabel: 'Gemini MCP server URL',
    snippet: (mcpUrl) => mcpUrl,
    step: () =>
      'Open gemini.google.com/customize/connectors → Add custom connector → paste this URL → sign in with Google. Syncs to Gemini on Android and iOS.',
  },
  {
    id: 'claude',
    label: 'Claude',
    fileHint: 'Web, mobile, desktop, CLI',
    snippetLabel: 'Claude MCP server URL',
    snippet: (mcpUrl) => mcpUrl,
    step: (mcpUrl) =>
      `Settings → Connectors → Add custom connector → paste this URL → Connect. For Claude Code: claude mcp add --transport http ghostbuild ${mcpUrl}`,
  },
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
    step: () =>
      'Add to ~/.gemini/config/mcp_config.json (shared by Antigravity desktop and agy CLI), then authenticate in MCP Servers.',
  },
  {
    id: 'codex',
    label: 'ChatGPT / Codex',
    fileHint: '~/.codex/config.toml',
    snippetLabel: 'Codex MCP config',
    snippet: (mcpUrl) => `[mcp_servers.ghostbuild]\nurl = "${mcpUrl}"`,
    step: (mcpUrl) =>
      `Add to ~/.codex/config.toml and run codex mcp login ghostbuild, or paste ${mcpUrl} into ChatGPT Connectors.`,
  },
  {
    id: 'chrome',
    label: 'Chrome / Other',
    fileHint: 'Browser extensions & MCP clients',
    snippetLabel: 'MCP server URL',
    snippet: (mcpUrl) => mcpUrl,
    step: () =>
      'Paste into Claude in Chrome or another MCP browser extension or client, then sign in with Google when prompted.',
  },
] as const;

/**
 * Remote MCP setup snippets for Gemini (web + mobile), Claude, Antigravity (desktop + agy CLI),
 * ChatGPT / Codex, and Chrome agent extensions. Uses OAuth 2.1 at `https://ghostbuild.dev/mcp`.
 */
export function McpSetupCard({ origin }: { origin?: string }) {
  const [selected, setSelected] = useState<McpClientId>('gemini');
  const [copiedId, setCopiedId] = useState<McpClientId | null>(null);
  const [failed, setFailed] = useState(false);

  const resolvedOrigin = (
    origin ?? ('window' in globalThis ? window.location.origin : 'https://ghostbuild.dev')
  ).replace(/\/$/, '');
  const mcpUrl = `${resolvedOrigin}/mcp`;
  const app = MCP_CLIENTS.find((item) => item.id === selected) ?? MCP_CLIENTS[0]!;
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
        <div role="tablist" aria-label="Choose AI app" className="flex flex-wrap gap-1.5">
          {MCP_CLIENTS.map((item) => (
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

      <p className="text-content-secondary">{app.step(mcpUrl)}</p>
      {failed ? (
        <p role="alert" className="text-content-error">
          Could not copy to clipboard.
        </p>
      ) : null}
    </div>
  );
}
