import type { SecretFinding } from './safety';

/**
 * Plain-English prompts a person pastes into Antigravity, Claude Code, Codex, or any other AI coding agent to build
 * personalized projects, store code, ship to Cloudflare, remix, fix errors, or answer comments.
 */

const DEFAULT_ORIGIN = 'https://cloudchef.build';

/** Official Google Antigravity desktop app download page (macOS, Windows, Linux). */
export const ANTIGRAVITY_DOWNLOAD_URL = 'https://antigravity.google/download';

function normalizedOrigin(origin = DEFAULT_ORIGIN): string {
  return origin.replace(/\/$/, '');
}

function setupPrefix(origin = DEFAULT_ORIGIN): string {
  const base = normalizedOrigin(origin);
  return `Read ${base}/cli/SKILL.md (or run curl -fsSL ${base}/install.sh | bash) to install cloudchef and sign in if needed, then`;
}

/** Build a personalized project from scratch, save it on CloudChef, and ship it live to Cloudflare. */
export function buildPersonalProjectPrompt(origin = DEFAULT_ORIGIN): string {
  return `${setupPrefix(origin)} help me build a personalized project for myself. Ask what I want to make, build it with a cloudflare.config.ts, make sure no .env files or secret keys are included, save it to my CloudChef account, and share the live link.`;
}

/** Save a local folder to CloudChef (stores any code; auto-ships when cloudflare.config.ts is present). */
export function saveProjectPrompt(origin = DEFAULT_ORIGIN): string {
  return `${setupPrefix(origin)} save this folder as a project on my CloudChef account. Check that no .env files or secret keys are included, push it to main, and if it has a cloudflare.config.ts (or if I ask to put it live), wait for shipping and share the live link.`;
}

/** Open an existing CloudChef project you can edit in your AI coding agent. */
export function openProjectInAiPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `${setupPrefix(origin)} open ${projectRef} (cloudchef repo clone ${projectRef}). Help me update it, check locally, and push back to CloudChef.`;
}

/** Connect a local folder to a newly created blank CloudChef project and push. */
export function populateNewProjectPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `${setupPrefix(origin)} connect this folder to ${projectRef} and push to main. Add cloudflare.config.ts if I ask to ship it live.`;
}

/** Remix someone else's public (or view-only) CloudChef project into your own personalized version. */
export function remixProjectInAiPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `${setupPrefix(origin)} remix ${projectRef} into my account (cloudchef repo fork ${projectRef} --clone). Help me personalize it, check locally, and push back to CloudChef.`;
}

/** Add Cloudflare shipping to an existing code-only project. */
export function enableShippingPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `${setupPrefix(origin)} open ${projectRef}, add a cloudflare.config.ts and build script so CloudChef ships it live to my Cloudflare account, verify locally, push to main, and share the live link.`;
}

/** Fix a failed CloudChef shipping run. */
export function fixDeployPrompt(args: {
  projectRef: string;
  branch: string;
  commit: string;
  stage?: string | null;
  reason?: string | null;
  origin?: string;
}): string {
  const details = [args.stage ? `stage: ${args.stage}` : null, args.reason?.trim() || null].filter(Boolean).join(' — ');
  return `Shipping ${args.projectRef} failed on ${args.branch} (${args.commit.slice(0, 7)})${details ? `: ${details}` : ''}. Using ${normalizedOrigin(args.origin)}/cli/SKILL.md, read the log with cloudchef run list -R ${args.projectRef}, fix it, verify locally, and push to ${args.branch}.`;
}

/** Fix live Worker errors reported by Cloudflare Workers Observability. */
export function fixRuntimeErrorPrompt(args: { projectRef: string; errorSummary: string; origin?: string }): string {
  return `My live project ${args.projectRef} is logging errors: ${args.errorSummary}. Using ${normalizedOrigin(args.origin)}/cli/SKILL.md, inspect recent logs with cloudchef logs -R ${args.projectRef} --errors, fix the bug, and push to main.`;
}

/** Remove committed `.env` files or hardcoded keys and move them to Cloudflare secrets. */
export function fixSecretLeakPrompt(args: {
  projectRef: string;
  findings: readonly SecretFinding[];
  origin?: string;
}): string {
  const items = args.findings
    .slice(0, 5)
    .map((item) => (item.line ? `${item.path}:${item.line} (${item.label})` : `${item.path} (${item.label})`))
    .join(', ');
  return `CloudChef flagged possible secrets in ${args.projectRef}: ${items}. Using ${normalizedOrigin(args.origin)}/cli/SKILL.md, remove hardcoded keys or secret files, read them from environment bindings, save each with cloudchef secret set -R ${args.projectRef}, add secret files to .gitignore, and push to main.`;
}

/** Handle feedback from a comment thread on the project's page. */
export function addressCommentPrompt(args: {
  projectRef: string;
  threadNumber: number;
  author: string;
  body: string;
  origin?: string;
}): string {
  const snippet = args.body.replace(/\s+/g, ' ').trim().slice(0, 280);
  return `In ${args.projectRef}, @${args.author} left comment #${args.threadNumber}: "${snippet}". Using ${normalizedOrigin(args.origin)}/cli/SKILL.md, pull the latest code, make the change if it fits, push to main, and reply/close comment #${args.threadNumber} with cloudchef thread.`;
}
