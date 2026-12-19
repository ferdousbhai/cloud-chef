# GhostBuild

A visual, friendly alternative to GitHub built for the generation that grew up on Instagram: a place where a person's
code and live deployments live together at `https://ghostbuild.dev` (with `cloudchef.build` 308-redirecting to
`ghostbuild.dev`). Users sign in with Google OAuth (`__Host-` host-only cookies), build locally by talking to their AI coding
agents (Antigravity, Claude Code, Codex, or any agent harness via the built-in `ghostbuild` skill and CLI), and push
with git. Hosting and deployment are handled internally on GhostBuild's own managed infrastructure (behind a
provider-agnostic `HostingProvider` abstraction—starting with our own Cloudflare backend under strict per-project
isolation, ready to plug in Google Cloud Run or other providers without changing the user experience).

Public profiles live at `/<username>` (visual preview grid) and projects live at `/<owner>/<slug>` (interactive Live
Preview, Code, Shipping, Comments, Settings, and 1-click Remix).

This repository holds the control plane (`app/`), the managed hosting runtime (`account-runtime/`), and the
`ghostbuild` CLI (`public/cli/ghostbuild`).

## Code index

- `app/server.ts`: control-plane Worker dispatch, CSP (`frame-src https:` for sandboxed live previews), and scheduled maintenance.
- `app/lib/.server/auth.ts`, `app/server-handlers/google-auth.ts`, `app/components/SignInPrompt.tsx`: Google OAuth-only sign-in, session management, auto-provisioning each signed-in user's personal managed space, and `@username` setup.
- `app/lib/.server/hosting/`, `app/lib/hosting-plans.ts`, `app/server-handlers/billing.ts`, `app/components/settings/HostingPlanCard.client.tsx`, `app/components/showcase/PricingPage.tsx`, `app/routes/pricing.tsx`: internal provider-agnostic hosting layer (`types.ts`, `platform-hosting.ts`, `cloudflare-provider.ts`, `plans.ts`, `stripe.ts`, `index.ts`) decoupling user projects from specific cloud vendors, sharing the platform runtime Worker, protecting platform credentials/runtimes from user deletion, enforcing invite-only free hosting and Stripe Starter ($5/mo) / Pro ($20/mo) quotas, immediate post-checkout confirmation (`/api/billing/confirm`), duplicate-subscription-safe upgrades via Stripe Billing Portal, public `/pricing` page, operator invite management (`/api/operator/invites*`), and `APP_BASE_DOMAIN` (`ghostbuild.dev`).
- `app/lib/cloudflare/data/organization-access.server.ts`, `app/lib/cloudflare/data/organizations.server.ts`, `app/server-handlers/organizations.ts`, `app/components/settings/OrganizationsCard.client.tsx`, `app/lib/workspace-name.ts`: spaces and collaborator access (`canUseConnection` is the single gate for space membership).
- `app/server-handlers/projects.ts`, `app/server-handlers/runtime-projects.ts`, `app/server-handlers/project-deletion.ts`, `app/lib/cloudflare/data/org-projects.server.ts`: projects kept in managed git storage (`description`, `hosting_provider`), empty project creation (`POST /api/projects/create`), one-time GitHub / ZIP imports, browser code/branches/commits/commit-diff/deploys/archive proxy routes, and multi-tenant runtime project callbacks.
- `app/server-handlers/project-operations.ts`, `app/lib/.server/cloudflare/user-account-api.ts`, `app/lib/.server/cloudflare/secret-scanner.ts`: live deployment operations routed through `HostingProvider.openOperations` for both Settings and the `ghostbuild` CLI: isolated runtime secrets (never stored in D1), custom domains (operator-zone gated on managed hosting), runtime logs, live app Safety & Health, forward-commit version rollback, branches CLI, comment threads CLI, and collaborator shares CLI.
- `app/server-handlers/project-shares.ts`, `app/lib/cloudflare/data/project-shares.server.ts`, `app/components/projects/ShareProjectDialog.client.tsx`, `app/routes/shared.tsx`: sharing a project by username or email (`view`, `edit`).
- `app/server-handlers/mcp.ts`, `app/server-handlers/mcp-oauth.ts`, `app/lib/cloudflare/data/mcp-oauth.server.ts`, `app/routes/oauth.authorize.tsx`, `app/components/projects/McpSetupCard.tsx`: Streamable HTTP remote MCP server at `/mcp` (11 tools: `list_projects`, `create_project`, `list_files`, `read_file`, `search_files`, `edit_files`, `push_files`, `get_deploy_status`, `get_runtime_logs`, `inspect_project`, `manage_project`) with OAuth 2.1 + PKCE + Dynamic Client Registration (public & confidential `client_secret_post`/`client_secret_basic`) + rotating refresh tokens (`/.well-known/oauth-protected-resource[/mcp]`, `/.well-known/oauth-authorization-server[/mcp]`, `/.well-known/openid-configuration[/mcp]`, `/oauth/register`, `/oauth/authorize`, `/oauth/token`) and CORS for first-class Gemini (web + Android/iOS), Chrome extensions, Antigravity (desktop + `agy` CLI), Claude (web/mobile/desktop/Chrome/Claude Code), and ChatGPT/Codex support.
- `app/server-handlers/command-line.ts`, `public/cli/ghostbuild`, `public/cli/SKILL.md`: the `ghostbuild` CLI (`auth`, `repo`, `branch`, `run`, `secret`, `domain`, `logs`, `thread`, `share`, `browse`, `api`, `config`, `skill`), built-in Agent Skill, device-code login, personal command-line tokens, and Smart HTTP git gateway (`/<owner>/<slug>.git/*` and `/git/<id>.git/*`).
- `app/server-handlers/github-projects.ts`, `app/lib/.server/github/`: GitHub, only as a one-time import source.
- `app/server-handlers/main-rewrite.ts`: owner-only `ghostbuild repo rewrite-main`.
- `app/lib/.server/cloudflare/project-repository.ts`: git storage operations (commits, merges, forks, read tokens, ZIP archives, streaming GitHub imports).
- `app/workflows/account-runtime-provisioning.ts`, `app/lib/.server/cloudflare/account-runtime-repository.ts`, `app/lib/.server/cloudflare/account-runtime-sweep.ts`: durable provisioning and upgrade sweeps for the shared managed platform runtime Worker.
- `app/lib/cloudflare/data/posts.server.ts`, `app/lib/.server/showcase/cover-media.ts`, `app/server-handlers/showcase.ts`, `app/lib/showcase-loaders.ts`, `app/components/showcase/`: visual-first profiles (`/<username>` with Follow, pinned projects, filters), `/explore` live gallery with search (`?q=...`) and feeds (`Latest`, `Most loved`, `Following`), live Home showcase strip, automated 1280×800 WebP cover capture + custom cover upload served via R2 (`/media/covers/*`) and `og:image`, interactive live previews (`ProjectPreview.tsx`), project pages (`/<owner>/<slug>` with Preview, Code, Shipping, Comments, Settings, Likes, live Remix banner), comment threads, notifications, and `/reports`.
- `account-runtime/src/index.ts`, `account-runtime/src/account-coordinator.ts`, `account-runtime/src/projects.ts`, `account-runtime/src/git-proxy.ts`: the managed platform runtime Worker serving git proxy, repository reads, imports/uploads/remixes, and build coordination.
- `account-runtime/src/project-builder.ts`, `account-runtime/src/cf-project-build.ts`, `account-runtime/src/cf-deploy.ts`, `account-runtime/src/base-container.ts`, `app/lib/.server/cloudflare/project-build-plan.ts`, `app/lib/.server/cloudflare/deploy-api-policy.ts`: zero-config auto-detect builds (pure static HTML, Vite/React/Astro/Vue/Svelte/etc.), optional provider-agnostic `ghostbuild.json` (static, JS/TS server `entry`, abstract `database`/`storage`/`kv` add-ons), restricted legacy `cloudflare.config.*` compatibility, and **hard per-project multi-tenant isolation** (`managedWorkerName`, `p-<id12>-` resource scoping, `deployTenantIsolationCheck`, `isDatabaseAllowedForProject`).
- `account-runtime/src/site-publish.ts`: plain HTML sites, and what a tab built, published from the runtime Worker with no container (links, `.assetsignore`, and sites over 2,000 files or 32 MB still go through one); `account-runtime/src/worker-publish.ts` reads a tab's server app into the upload `cf` would send and applies its D1 migrations.
- `account-runtime/src/own-resources.ts`: finds or makes the project-scoped database, KV store and bucket a Worker's settings ask for by no id, for both ways of publishing.
- `tab-build/`, `app/lib/tab-build.client.ts`, `app/components/projects/TabBuilds.client.tsx`, `account-runtime/src/tab-build.ts`: sites and server apps (`cloudflare.config.ts` with Cloudflare's Vite plugin 2) that Vite 8 alone builds, built in the open project page of someone who may publish them, with no container: the page asks for work (`/api/projects/:id/tab-build`), a sandboxed frame with no network (`public/_headers`) runs the project's own Vite on WebAssembly tools, and the builder publishes what comes back. `BUILD_MACHINE_PROJECT_IDS` (`cloudflare.config.ts`) lists the live client sites no tab builds. The container does whatever a tab can't or didn't. `scripts/build-tab-build.mjs` bundles it into `public/tab-build/` (generated).
- `app/components/ui/` (dialogs, menus and messages on the browser's own `<dialog>` and popovers), `app/lib/markdown.ts` (comments and READMEs), `tab-build/yaml.ts`, `semver.ts` and `glob.ts` (lockfiles, versions and Tailwind's sources), `app/lib/.server/cloudflare/memory-fs.ts` (git's objects in memory): our own narrow versions, instead of packages.
- `migrations/` and `cloudflare.config.ts`: control-plane schema (`0088_managed_platform.sql`, `0089_visual_showcase.sql`, `0090_hosting_plans_and_billing.sql`, `0091_mcp_oauth.sql`, `0092_scale_tier_and_usage_monitor.sql`, `0093_mcp_oauth_tokens.sql`) and Worker bindings (`SHOWCASE_MEDIA` R2 bucket, `BROWSER` Browser Rendering, `MCP_OAUTH_RATE_LIMITER`, `APP_BASE_DOMAIN=ghostbuild.dev`).

## Invariants

- Product code is self-contained in this repository; do not depend on sibling repositories.
- Hosting and deployment are strictly internal platform concerns behind `app/lib/.server/hosting/`; users never connect a cloud account or see cloud-vendor setup in the product.
- Every project on managed hosting is strictly isolated: deterministic unique deployment names (`cc-<slug>-<id8>`), per-project scoped resources (`p-<id12>-*`), no cross-project service/DB/KV/R2/Queue/Workflow bindings, user apps served on `*.ghostbuild.dev` isolated from `ghostbuild.dev` via `__Host-` host-only cookies, and operator zones never exposed to non-operator users.
- Runtime secret values are never stored in CloudChef D1 or Durable Object storage.
- Every new top-level page is added to `RESERVED` in `app/lib/usernames.ts` first: people's pages are at `/<username>`.
- Do not hand-edit generated route trees, Worker binding types, or generated bundle modules. After changing `account-runtime/`, run `pnpm run generate:artifacts`.

## Commands

```sh
pnpm run validate
pnpm run ops
pnpm run ops:json
```

The ops commands read production state through the operator's `cf` CLI login (`cf auth login`, or
`CLOUDFLARE_API_TOKEN`) and must remain read-only.
