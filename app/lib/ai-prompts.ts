import type { SecretFinding } from './safety';

/**
 * Plain-English prompts a person pastes into Antigravity, Claude Code, Codex, or any other local AI coding agent
 * to build projects, save code, ship live on CloudChef, remix, fix errors, or answer comments.
 */

const DEFAULT_ORIGIN = 'https://ghostbuild.dev';

/** Official Google Antigravity desktop app download page (macOS, Windows, Linux). */
export const ANTIGRAVITY_DOWNLOAD_URL = 'https://antigravity.google/download';

function normalizedOrigin(origin = DEFAULT_ORIGIN): string {
  return origin.replace(/\/$/, '');
}

function setupPrefix(origin = DEFAULT_ORIGIN): string {
  const base = normalizedOrigin(origin);
  return `Read ${base}/cli/SKILL.md (or run curl -fsSL ${base}/install.sh | bash) to install ghostbuild and sign in if needed, then`;
}

/** Build a personalized project from scratch, save it on GhostBuild, and ship it live. */
export function buildPersonalProjectPrompt(origin = DEFAULT_ORIGIN): string {
  return `${setupPrefix(origin)} help me build a project. Ask what I want to make, build it locally (static HTML, Vite/React, or add ghostbuild.json if it needs a backend/database), make sure no .env files or secret keys are committed, push it to GhostBuild, and share the live link.`;
}

/** Save a local folder to GhostBuild (stores any code; auto-ships web apps on push). */
export function saveProjectPrompt(origin = DEFAULT_ORIGIN): string {
  return `${setupPrefix(origin)} save this folder as a project on GhostBuild. Check that no .env files or secret keys are included, push it to main, wait for shipping if it's a web app, and share the project and live links.`;
}

/** Open an existing GhostBuild project you can edit in your local AI coding agent. */
export function openProjectInAiPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `${setupPrefix(origin)} open ${projectRef} (ghostbuild repo clone ${projectRef}). Help me update it, check locally, and push back to GhostBuild.`;
}

/** Connect a local folder to a newly created blank GhostBuild project and push. */
export function populateNewProjectPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `${setupPrefix(origin)} connect this folder to ${projectRef} and push to main so it goes live on GhostBuild.`;
}

/** Remix someone else's public (or view-only) GhostBuild project into your own personalized version. */
export function remixProjectInAiPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `${setupPrefix(origin)} remix ${projectRef} into my account (ghostbuild repo fork ${projectRef} --clone). Help me personalize it, check locally, and push back to GhostBuild.`;
}

/** Make a code-only project ship live on GhostBuild. */
export function enableShippingPrompt(projectRef: string, origin = DEFAULT_ORIGIN): string {
  return `${setupPrefix(origin)} open ${projectRef}, make it ship live on GhostBuild (with an index.html, a web build script, or a ghostbuild.json), verify locally, push to main, and share the live link.`;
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
  return `Shipping ${args.projectRef} failed on ${args.branch} (${args.commit.slice(0, 7)})${details ? `: ${details}` : ''}. Using ${normalizedOrigin(args.origin)}/cli/SKILL.md, read the log with ghostbuild run list -R ${args.projectRef}, fix it, verify locally, and push to ${args.branch}.`;
}

/** Fix live runtime errors reported by GhostBuild logs. */
export function fixRuntimeErrorPrompt(args: { projectRef: string; errorSummary: string; origin?: string }): string {
  return `My live project ${args.projectRef} is logging errors: ${args.errorSummary}. Using ${normalizedOrigin(args.origin)}/cli/SKILL.md, inspect recent logs with ghostbuild logs -R ${args.projectRef} --errors, fix the bug, and push to main.`;
}

/** Remove committed `.env` files or hardcoded keys and move them to GhostBuild secrets. */
export function fixSecretLeakPrompt(args: {
  projectRef: string;
  findings: readonly SecretFinding[];
  origin?: string;
}): string {
  const items = args.findings
    .slice(0, 5)
    .map((item) => (item.line ? `${item.path}:${item.line} (${item.label})` : `${item.path} (${item.label})`))
    .join(', ');
  return `GhostBuild flagged possible secrets in ${args.projectRef}: ${items}. Using ${normalizedOrigin(args.origin)}/cli/SKILL.md, remove hardcoded keys or secret files, read them from environment bindings, save each with ghostbuild secret set -R ${args.projectRef}, add secret files to .gitignore, and push to main.`;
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
  return `In ${args.projectRef}, @${args.author} left comment #${args.threadNumber}: "${snippet}". Using ${normalizedOrigin(args.origin)}/cli/SKILL.md, pull the latest code, make the change if it fits, push to main, and reply/close comment #${args.threadNumber} with ghostbuild thread.`;
}
