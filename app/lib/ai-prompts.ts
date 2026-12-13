import type { SecretFinding } from './safety';

/**
 * Plain-English prompts a person can paste into Antigravity or any other AI coding agent to build a personalized
 * project, save code, ship a live site to their Cloudflare account, remix a project, fix errors, or respond to
 * comments without typing git commands.
 */

const DEFAULT_ORIGIN = 'https://cloudchef.build';

/** Official Google Antigravity desktop app download page (macOS, Windows, Linux). */
export const ANTIGRAVITY_DOWNLOAD_URL = 'https://antigravity.google/download';

function skillUrl(origin = DEFAULT_ORIGIN): string {
  return `${origin.replace(/\/$/, '')}/cli/SKILL.md`;
}

/** Build a personalized project from scratch, save it on CloudChef, and ship it live to Cloudflare. */
export function buildPersonalProjectPrompt(origin = DEFAULT_ORIGIN): string {
  return `Using ${skillUrl(origin)}, install cloudchef and sign in if needed, then help me build a personalized project tailored to what I need. Ask me a few quick questions about how I'll use it, build it with a cloudflare.config.ts, check that no .env files or secret keys are included, save it to my CloudChef account, and share the live link once it finishes shipping.`;
}

/** Save a local folder to CloudChef (and ship it live if it has a Cloudflare config). */
export function saveProjectPrompt(origin = DEFAULT_ORIGIN): string {
  return `Using ${skillUrl(origin)}, install cloudchef and sign in if needed, then save this folder as a new project on my CloudChef account. Check that no .env files or secret keys are included, push it to CloudChef, and if it has a cloudflare.config.ts, wait for it to finish shipping and share the live link.`;
}

/** Save and ship a local folder live to Cloudflare via CloudChef. */
export function shipAppPrompt(origin = DEFAULT_ORIGIN): string {
  return `Using ${skillUrl(origin)}, install cloudchef and sign in if needed, make sure this project has a working cloudflare.config.ts, check that no .env files or API keys are included, push it to my CloudChef account, and share the live link once it finishes shipping.`;
}

/** Work on any existing CloudChef project when none is pre-selected yet. */
export function workOnAnyProjectPrompt(origin = DEFAULT_ORIGIN): string {
  return `Using ${skillUrl(origin)}, install cloudchef and sign in if needed, list my CloudChef projects (cloudchef repo list), and let me pick one to open and update — then verify locally and push my changes back to CloudChef.`;
}

/** Open an existing CloudChef project you can edit in Antigravity or another coding agent. */
export function openProjectInAiPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `Using ${skillUrl(origin)}, install cloudchef and sign in if needed, then open my CloudChef project ${projectRef} (cloudchef repo clone ${projectRef}). Inspect how it works, help me make changes, verify locally, and push the update back to CloudChef.`;
}

/** Start pushing code into a newly created empty CloudChef project. */
export function populateNewProjectPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `Using ${skillUrl(origin)}, install cloudchef and sign in if needed, then connect this folder to my new CloudChef project ${projectRef} and push the code to main. If I ask to make it live on Cloudflare, add cloudflare.config.ts too and share the live link once it finishes shipping.`;
}

/** Remix someone else's public (or view-only) CloudChef project into your own personalized version. */
export function remixProjectInAiPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `Using ${skillUrl(origin)}, install cloudchef and sign in if needed, then remix the CloudChef project ${projectRef} into my account (cloudchef repo fork ${projectRef} --clone). Inspect how it works, help me personalize it for my own use, verify locally, and push my changes back to CloudChef.`;
}

/** Add Cloudflare shipping to an existing code-only project. */
export function enableShippingPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `Using ${skillUrl(origin)}, open my CloudChef project ${projectRef}, add a cloudflare.config.ts and build script so CloudChef can ship it live to my Cloudflare account, verify the build locally, push to main, and share the live link.`;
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
  return `Shipping my CloudChef project ${args.projectRef} failed on ${args.branch} (version ${args.commit.slice(0, 7)})${details ? `: ${details}` : ''}. Using ${skillUrl(args.origin)}, read the log with cloudchef run list -R ${args.projectRef}, fix the issue, verify the build locally, and push to ${args.branch}.`;
}

/** Fix live Worker errors reported by Cloudflare Workers Observability. */
export function fixRuntimeErrorPrompt(args: { projectRef: string; errorSummary: string; origin?: string }): string {
  return `My live CloudChef project ${args.projectRef} is logging errors: ${args.errorSummary}. Using ${skillUrl(args.origin)}, pull the latest version, inspect recent logs with cloudchef logs -R ${args.projectRef} --errors, fix the bug, and push to main.`;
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
  return `CloudChef flagged possible secrets in ${args.projectRef}: ${items}. Using ${skillUrl(args.origin)}, remove any hardcoded keys or secret files from the project, read them from environment bindings instead, save each value safely with cloudchef secret set -R ${args.projectRef}, add secret files to .gitignore, and push to main.`;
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
  return `In my CloudChef project ${args.projectRef}, @${args.author} left comment #${args.threadNumber}: "${snippet}". Using ${skillUrl(args.origin)}, pull the latest code, make the change if it fits the project, push to main, and reply to close comment #${args.threadNumber} with cloudchef thread reply and cloudchef thread close.`;
}
