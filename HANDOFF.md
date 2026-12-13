# Handoff

Kept current and committed; only the plan ahead. The repository is public: no names of people, their projects or
spaces, no billing figures, and no unfixed security weaknesses here.

Production: see `git log`; confirm at `/api/version` after each push.

Goal: a visual, Instagram-generation alternative to GitHub where a person's code and live deployments live together.
Users sign in with Google OAuth, build locally with their AI coding agents (Antigravity, Claude Code, Codex, or any
harness via the `cloudchef` CLI and skill), and push with git. Hosting and deployments run on CloudChef's own managed
infrastructure behind `app/lib/.server/hosting/` (starting with our Cloudflare platform runtime under strict
per-project isolation; ready for GCP Cloud Run next).

Release: `pnpm run validate`, push to `main` (Workers Builds migrates D1 and deploys), confirm `/api/version`; the
shared platform runtime upgrades automatically within ~15 minutes (verified via `pnpm run ops`).

## Next

1. Wire up a dedicated wildcard app domain via `APP_BASE_DOMAIN` (e.g., `*.cloudchef.app`, separate eTLD+1 from
   `cloudchef.build`) and automated custom domain DNS verification for managed users.
2. Add the second `HostingProvider` implementation (`gcp`: Google Cloud Run + Artifact Registry) behind
   `app/lib/.server/hosting/` for Docker/Python/Go/long-running backend projects.
3. Optional: add automated screenshot capture for non-frameable sites so even `X-Frame-Options: DENY` apps show visual
   snapshots on `/<username>` and `/`.
4. Keep an eye on `picomatch` advisory `GHSA-fc5q-39xc-vjpf` in `pnpm-workspace.yaml` `audit.ignore`; drop once a
   patched release ships.

## Watch out

- `org_projects` is referenced by ten tables and by itself (`copied_from`): any rebuild of `org_projects` must step
  them all aside.
- `platform_hosting_backends` protects the shared platform host runtime and authorization from user account or space
  deletion (`unusedCloudflareAuthorization`, `deleteOrganizationAccountRuntime`). Never remove that guard.
- Keep `CLOUDFLARE_OAUTH_CLIENT_ID` / `CLOUDFLARE_OAUTH_CLIENT_SECRET` / `CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY` in the
  Worker environment until the operator hosting authorization in D1 is replaced with `PLATFORM_HOSTING_API_TOKEN`.
