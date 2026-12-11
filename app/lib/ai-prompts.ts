import type { SecretFinding } from './safety';

/**
 * Plain-English prompts a creator can paste into the Antigravity desktop app (or another coding agent) to ship,
 * customize, debug, or secure a CloudChef app without typing git or terminal commands themselves.
 */

const DEFAULT_ORIGIN = 'https://cloudchef.build';

/** Official Google Antigravity desktop app download page (macOS, Windows, Linux). */
export const ANTIGRAVITY_DOWNLOAD_URL = 'https://antigravity.google/download';

/** Recommended reasoning model and thinking level in the Antigravity desktop app model picker. */
export const ANTIGRAVITY_MODEL = 'Gemini 4 Neon';
export const ANTIGRAVITY_EFFORT = 'Extra (XHigh)';

function skillUrl(origin = DEFAULT_ORIGIN): string {
  return `${origin.replace(/\/$/, '')}/cli/SKILL.md`;
}

/** Ship a local app folder to CloudChef from Antigravity or another coding agent. */
export function shipAppPrompt(origin = DEFAULT_ORIGIN): string {
  return `Using ${skillUrl(origin)}, install cloudchef and sign in if needed, then ship this app to my CloudChef account. Make sure it has a working cloudflare.config.ts, check that no .env files or API keys are committed, push it to CloudChef, and share the live URL once it finishes deploying.`;
}

/** Work on any existing CloudChef project when none is pre-selected yet. */
export function workOnAnyProjectPrompt(origin = DEFAULT_ORIGIN): string {
  return `Using ${skillUrl(origin)}, install cloudchef and sign in if needed, list my CloudChef projects (cloudchef repo list), and let me pick one to clone and update — then verify locally and push to main to publish live.`;
}

/** Open an existing CloudChef project you can edit in Antigravity to inspect, update, and publish it. */
export function openProjectInAiPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `Using ${skillUrl(origin)}, install cloudchef and sign in if needed, then clone my CloudChef project ${projectRef} (cloudchef repo clone ${projectRef}). Inspect how it's structured, help me make changes, verify locally, and push to main to publish live.`;
}

/** Fork and clone someone else's public (or view-only) CloudChef project so you can customize and publish your own copy. */
export function remixProjectInAiPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `Using ${skillUrl(origin)}, install cloudchef and sign in if needed, then fork and clone the CloudChef project ${projectRef} into my account (cloudchef repo fork ${projectRef} --clone). Inspect how it's structured, help me customize it, verify locally, and push to main to publish my copy live.`;
}

/** Fix a failed CloudChef build or publish. */
export function fixDeployPrompt(args: {
  projectRef: string;
  branch: string;
  commit: string;
  stage?: string | null;
  reason?: string | null;
  origin?: string;
}): string {
  const details = [args.stage ? `stage: ${args.stage}` : null, args.reason?.trim() || null].filter(Boolean).join(' — ');
  return `My CloudChef publish for ${args.projectRef} failed on ${args.branch} (commit ${args.commit.slice(0, 7)})${details ? `: ${details}` : ''}. Using ${skillUrl(args.origin)}, check the build log with cloudchef run list -R ${args.projectRef}, fix the issue, verify the build locally, and push to ${args.branch}.`;
}

/** Fix live Worker errors reported by Cloudflare Workers Observability. */
export function fixRuntimeErrorPrompt(args: { projectRef: string; errorSummary: string; origin?: string }): string {
  return `My live CloudChef app ${args.projectRef} is logging errors: ${args.errorSummary}. Using ${skillUrl(args.origin)}, pull the latest code, inspect recent logs with cloudchef logs -R ${args.projectRef} --level error, fix the bug, and push to main.`;
}

/** Remove committed `.env` files or hardcoded keys and move them to Worker secrets. */
export function fixSecretLeakPrompt(args: {
  projectRef: string;
  findings: readonly SecretFinding[];
  origin?: string;
}): string {
  const items = args.findings
    .slice(0, 5)
    .map((item) => (item.line ? `${item.path}:${item.line} (${item.label})` : `${item.path} (${item.label})`))
    .join(', ');
  return `CloudChef flagged possible secrets in ${args.projectRef}: ${items}. Using ${skillUrl(args.origin)}, remove any hardcoded keys or secret files from git, read them from env bindings instead, save each value safely with cloudchef secret set -R ${args.projectRef}, add secret files to .gitignore, and push to main.`;
}

/** Handle feedback from a comment thread on the project's post. */
export function addressCommentPrompt(args: {
  projectRef: string;
  threadNumber: number;
  author: string;
  body: string;
  origin?: string;
}): string {
  const snippet = args.body.replace(/\s+/g, ' ').trim().slice(0, 280);
  return `In my CloudChef app ${args.projectRef}, @${args.author} left comment #${args.threadNumber}: "${snippet}". Using ${skillUrl(args.origin)}, pull the latest code, make the change if it fits the app, push to main, and reply to close comment #${args.threadNumber} with cloudchef thread reply and cloudchef thread close.`;
}

/** Allow CloudChef to embed the live app interactively on its post page. */
export function allowEmbedPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `Update my CloudChef app ${projectRef} so its Content-Security-Policy frame-ancestors header allows ${origin.replace(/\/$/, '')} (and remove X-Frame-Options: DENY if set), so visitors can try the live app right inside my CloudChef post. Then push to main using ${skillUrl(origin)}.`;
}
