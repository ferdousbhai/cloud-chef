# Architecture

CloudChef separates **local software creation** (talking to your AI coding agents—Antigravity, Claude Code, Codex, or
any harness via the `cloudchef` CLI and skill) from **CloudChef-managed git storage, builds, live hosting, and visual
sharing**.

## System Overview

1. **Control plane (`cloudchef`, `app/`)** — handles Google OAuth sign-in, automatic personal space provisioning,
   collaborator access, visual profiles (`/<username>`) and project studio pages (`/<owner>/<slug>`), comment threads,
   Smart HTTP git proxying, and live operations proxying (`secrets`, `domains`, `logs`) routed through an internal
   provider-agnostic `HostingProvider` interface (`app/lib/.server/hosting/`).
2. **Managed hosting runtime (`account-runtime/`, v1 Cloudflare backend)** — a shared internal platform runtime Worker
   (`cloudchef-account-<hash>`) behind `cloudflareHostingProvider`:
   - Git repository storage (`ARTIFACTS`, namespace `cloudchef`) — stores every project's git repository (`t-<projectId>`)
     and full branch/commit history, serving tree/blob/commits/branches/commit-diff/archive reads and Smart HTTP git.
   - `AccountCoordinator` singleton SQLite Durable Object — holds base container snapshots, activity heartbeats, and
     upgrade windows.
   - `ProjectBuilder` Container Durable Object (one DO per project) — builds and deploys commits automatically under
     strict multi-tenant isolation.
   - Additional hosting providers (such as Google Cloud Run for arbitrary containers/backends) plug in behind the same
     `HostingProvider` interface without changing user auth, CLI, or UI.
3. **Local CLI & Agent Skill (`cloudchef`, `public/cli/cloudchef`, `public/cli/SKILL.md`)** — single zero-dependency
   bash script plus Agent Skill used by humans and local coding agents to create, clone, push, manage branches, remix,
   delete, watch ships, manage secrets, read runtime logs, manage comment threads, and share projects.

## Multi-Tenant Isolation & Security Boundary

- **Origin isolation:** user-deployed apps run on provider-isolated origins (e.g., `*.workers.dev` or a separate
  `APP_BASE_DOMAIN` like `*.cloudchef.app`), never on `cloudchef.build`.
- **Per-project naming:** new projects deploy under deterministic, globally unique names (`cc-<slug>-<id8>`, enforced
  by D1 `idx_org_projects_deploy_worker_global`). Existing legacy projects keep their recorded deployment name.
- **Hard binding & resource isolation (`deployTenantIsolationCheck`, `isDatabaseAllowedForProject`):**
  - Cross-project Worker service bindings, foreign Durable Objects, and tail consumers are refused.
  - Every new D1 database, KV namespace, R2 bucket, Queue, or Workflow must carry this project's unique `p-<id12>-`
    prefix; D1 SQL migrations are refused on any database not owned by the project (or grandfathered on its existing
    live Worker).
  - Account-wide/sensitive bindings (`send_email`, `ai`, `browser`, `pipelines`, etc.) are blocked for new tenant apps.
  - Operator Cloudflare DNS zones are never listed or attachable by non-operator users.
  - User account or space deletion never revokes platform credentials or deletes the shared platform runtime.
- **Secrets:** runtime secret values are never stored in CloudChef D1; reads/writes proxy straight to isolated runtime
  secret storage and return names only.

## Zero-Config Builds & `cloudchef.json`

`buildPlan` (`app/lib/.server/cloudflare/project-build-plan.ts`) evaluates every commit inside the trusted Worker before
booting a build container:

1. **Explicit opt-out:** `cloudchef.json` with `"deploy": false` or `"type": "none"` keeps the repo code-only.
2. **Provider-agnostic `cloudchef.json`:**
   - Static sites: `{ "output": "dist", "build": "pnpm build", "spa": true }`
   - JS/TS server apps: `{ "entry": "src/index.ts", "output": "dist", "database": true, "storage": true, "kv": true }`
     — bundled with esbuild into Build Output `v1` with project-scoped `p-<id12>-*` bindings (`DB`, `STORAGE`, `KV`).
3. **Legacy `cloudflare.config.{ts,mts,js,mjs}` compatibility:** builds via `package.json` `build` and applies
   `scopeConfigResourcesForProject` + `deployTenantIsolationCheck` before shipping.
4. **Zero-config auto-detect:**
   - Pure static HTML (`index.html` at root, no build script) seals directly to static assets with zero install/build.
   - Standard web apps (`package.json` with a `build` script + web framework dependency or `index.html`) build and
     auto-publish `dist`, `build`, `out`, `public`, `.output/public`, or `_site` (or emitted Build Output).
   - Pure code repos (Python, Go, Rust, docs, libraries) store cleanly in git with zero builds.

## Visual Web UI (`/` · `/<username>` · `/<owner>/<slug>`)

- **Home (`/`):** Google-only sign-in when signed out; visual 16:10 live-preview project cards when signed in.
- **Profile (`/<username>`):** Instagram-inspired profile header with studio ring avatar, live stats, bio, and 3-column
  visual preview grid.
- **Project page (`/<owner>/<slug>`):** interactive Live Preview tab (default when live, with Desktop/Mobile viewport
  toggle), Code (branches, rendered README, commit diffs, ZIP download), Shipping (versions, health, logs, 1-click
  restore), Comments, and Settings.
