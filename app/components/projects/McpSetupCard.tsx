import { useState } from 'react';
import { Button, buttonClassNames } from '@ui/Button';
import { CheckIcon, CopyIcon, ExternalLinkIcon } from '~/components/ui/inline-icons';
import { trackFunnelEvent } from '~/lib/funnel';
import { classNames } from '~/utils/classNames';

type McpClientId = 'gemini' | 'claude' | 'antigravity' | 'codex' | 'chrome';

type McpClientConfig = {
  id: McpClientId;
  label: string;
  platformHint: string | null;
  codeHint?: boolean;
  snippetLabel: string;
  snippet: (mcpUrl: string) => string;
  connectHref?: (mcpUrl: string) => string;
  connectLabel?: string;
  step: string;
  cliCommand?: (mcpUrl: string) => string;
  cliLabel?: string;
};

const MCP_CLIENTS: readonly McpClientConfig[] = [
  {
    id: 'gemini',
    label: 'Gemini',
    platformHint: 'Web, iPhone & Android',
    snippetLabel: 'Gemini connection link',
    snippet: (mcpUrl) => mcpUrl,
    connectHref: (mcpUrl) => `https://gemini.google.com/customize/connectors?mcp_url=${encodeURIComponent(mcpUrl)}`,
    connectLabel: 'Connect in Gemini',
    step: 'Click Connect in Gemini and sign in with Google. Syncs to Gemini on phone and web.',
  },
  {
    id: 'claude',
    label: 'Claude',
    platformHint: 'Web, Mac, iPhone & Android',
    snippetLabel: 'Claude connection link',
    snippet: (mcpUrl) => mcpUrl,
    connectHref: () => 'https://claude.ai/directory/ghostbuild',
    connectLabel: 'Connect in Claude',
    step: 'Click Connect in Claude and sign in with Google. Syncs across web, Mac, and phone.',
    cliCommand: (mcpUrl) => `claude mcp add --transport http ghostbuild ${mcpUrl}`,
    cliLabel: 'Claude Code CLI',
  },
  {
    id: 'codex',
    label: 'ChatGPT',
    platformHint: 'Web, Mac, iPhone & Android',
    snippetLabel: 'ChatGPT connection link',
    snippet: (mcpUrl) => mcpUrl,
    connectHref: () => 'https://chatgpt.com/#settings/Connectors',
    connectLabel: 'Open ChatGPT Connectors',
    step: 'Click Open ChatGPT Connectors (copies the link), turn on Developer Mode, click Create app, and paste it in.',
    cliCommand: (mcpUrl) => `codex mcp add ghostbuild --url ${mcpUrl}`,
    cliLabel: 'Codex CLI',
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    platformHint: '~/.gemini/config/mcp_config.json',
    codeHint: true,
    snippetLabel: 'Antigravity config',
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
    step: 'Add this to ~/.gemini/config/mcp_config.json, then sign in under MCP Servers in Antigravity.',
  },
  {
    id: 'chrome',
    label: 'Other',
    platformHint: 'Browser extensions & other AI apps',
    snippetLabel: 'Connection link',
    snippet: (mcpUrl) => mcpUrl,
    step: 'Paste this link into Claude in Chrome or any AI app with custom connectors, then sign in with Google.',
  },
] as const;

/**
 * Remote MCP setup snippets for Gemini (web + mobile), Claude, ChatGPT, Antigravity, and browser extensions.
 * Uses OAuth 2.1 at `https://ghostbuild.dev/mcp`.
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
      trackFunnelEvent('connect_ai_cta', `copy:${app.id}`);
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
              onClick={() => {
                setSelected(item.id);
                trackFunnelEvent('connect_ai_tab', item.id);
              }}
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
        {app.platformHint ? (
          app.codeHint ? (
            <code className="font-mono text-[11px] text-content-tertiary">{app.platformHint}</code>
          ) : (
            <span className="text-[11px] text-content-tertiary">{app.platformHint}</span>
          )
        ) : null}
      </div>

      {app.connectHref && app.connectLabel ? (
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={app.connectHref(mcpUrl)}
            target="_blank"
            rel="noreferrer"
            onClick={() => {
              trackFunnelEvent('connect_ai_cta', app.id);
              if (app.id === 'codex') {
                void copySnippet();
              }
            }}
            className={buttonClassNames({ variant: 'primary', size: 'sm' })}
          >
            {app.connectLabel}
            <ExternalLinkIcon className="size-3.5" aria-hidden />
          </a>
        </div>
      ) : null}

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
      {app.cliCommand ? (
        <details className="text-[11px] text-content-tertiary">
          <summary className="cursor-pointer select-none hover:text-content-secondary">
            For developers: {app.cliLabel ?? 'terminal'}
          </summary>
          <code className="mt-1.5 block overflow-x-auto rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-2 font-mono text-content-primary select-all">
            {app.cliCommand(mcpUrl)}
          </code>
        </details>
      ) : null}
      {failed ? (
        <p role="alert" className="text-content-error">
          Could not copy to clipboard.
        </p>
      ) : null}
    </div>
  );
}
