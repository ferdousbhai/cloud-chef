# Handoff

Kept current and committed; only the plan ahead. The repository is public: no names of people, their projects or
spaces, no billing figures, and no unfixed security weaknesses here.

Production: see `git log`; confirm at `/api/version` after each push.

Goal: build personalized projects, store code, and ship software built locally (with Antigravity, Claude Code, Codex, or
any AI coding agent via the built-in `cloudchef` skill and CLI) directly into your own Cloudflare account via git +
`cf`, and share projects with collaborators or publicly at `/<owner>/<slug>`. Each connected Cloudflare account has one
thin account runtime (`cloudchef-account-<hash>`) providing Cloudflare Artifacts git storage and `ProjectBuilder`
container builds (running automatically when `cloudflare.config.ts` is present; code-only projects save cleanly with
zero builds).

Release: `pnpm run validate`, push to `main` (Workers Builds deploys), confirm `/api/version`; account runtimes upgrade
automatically within about 15 minutes (verified via `pnpm run ops`).

## Next

1. Test end-to-end with a second Cloudflare account:
   - Collaborator `view` and `edit` sharing (including inviting a user without a Cloudflare account of their own).
   - Collaborator publish restriction (`--provision=false` + `addedResources` check when a collaborator adds a new
     binding, followed by owner retry with `--provision=true`).
   - Private project visibility at `/<owner>/<slug>` (accessible to invited members, 404 to everyone else).
   - 1-click Remix across two different Cloudflare accounts.
2. Clean up remaining `LEGACY_TOLERATED_OAUTH_SCOPES` (`workers-ci.read`, `workers-ci.write`, `ai.read`, `aig.write`,
   `secrets-store.write`) once existing connected accounts have refreshed without them.
3. Keep an eye on `picomatch` advisory `GHSA-fc5q-39xc-vjpf` in `pnpm-workspace.yaml` `audit.ignore`; drop once a
   patched release ships.

## Watch out

- `org_projects` is referenced by ten tables (`org_project_access`, `project_deployments`, `project_main_pushes`,
  `project_main_rewrites`, `project_invitations`, `project_slug_redirects`, `posts`, `post_comments`, `pending_copies`,
  `notifications`) and by itself (`copied_from`): any rebuild of `org_projects` must step them all aside.
- `organizations.managed_host_org_id` stays (SQLite cannot drop a foreign-key column in place), fenced by 0075's
  triggers.
- Migration 0074's rollout triggers (`cloudflare_connections_personal_space_during_rollout`,
  `org_projects_space_during_rollout`) stay because historical test fixtures insert `cloudflare_connections` with
  `user_id` or `org_projects` without `org_id`.
