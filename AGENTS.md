# CloudChef

A place to ship and share software you build locally (with coding agents like Antigravity / Agy): a person develops
locally, pushes to their project's git repository in their own Cloudflare account's Artifacts, CloudChef builds and
deploys it in their Cloudflare account with `cf` (`cloudflare.config.ts`), and they can share it with collaborators or
publish it on their page (`/<username>` and `/<owner>/<slug>`) for anyone to try, inspect, discuss, and fork. Every
change should make shipping, inspecting, or sharing easier.

This repository holds the Cloudflare control plane (`app/`), the thin per-account runtime (`account-runtime/`), and the
`cloudchef` CLI (`public/cli/cloudchef`).

## Code index

- `app/server.ts`: control-plane Worker dispatch and scheduled maintenance.
- `app/lib/.server/auth.ts`, `app/server-handlers/email-auth.ts`, `app/server-handlers/google-auth.ts`, `app/components/SignInPrompt.tsx`: sessions and sign-in (Google or an emailed link for anyone, Cloudflare for accounts made with it), the username asked for first, and choosing where to build; a session's context is the Cloudflare connection it works in.
- `app/lib/sign-in-account-notice.ts`, `app/components/ProveAddressAfterCloudflare.tsx`: a Google or emailed-link sign-in whose address an account made with Cloudflare already carries makes no second account; the person signs in with Cloudflare and the address is proven on that account.
- `app/lib/cloudflare/data/organization-access.server.ts`, `app/lib/cloudflare/data/organizations.server.ts`, `app/server-handlers/organizations.ts`, `app/components/settings/OrganizationsCard.client.tsx`, `app/lib/workspace-name.ts`, `app/lib/.server/cloudflare/retire-spaces.ts`: spaces: every place a person ships is an organization with the people in it and one Cloudflare connection (`personal_user_id` for a person's own account); people join via a shared project, admins pause, remove, or promote them, and `canUseConnection` is the single check for connection access.
- `app/server-handlers/projects.ts`, `app/server-handlers/runtime-projects.ts`, `app/lib/cloudflare/data/org-projects.server.ts`: projects kept in Cloudflare Artifacts, one-time imports from GitHub or an uploaded ZIP (`app/lib/.server/cloudflare/zip-extract.ts`), browser code/history/deploys/archive proxy routes (`/api/projects/:id/{commits,tree,blob,archive,deployments,deploy-log,deploy-retry}`), members' view/edit roles, and the runtime's open, imported, build-status, and site calls.
- `app/server-handlers/project-operations.ts`, `app/lib/.server/cloudflare/user-account-api.ts`, `app/lib/.server/cloudflare/secret-scanner.ts`: live Worker operations proxied directly to the owner's Cloudflare account for both the Settings tab and the `cloudchef` CLI: Worker secrets (`/api/projects/:id/secrets*`, `/api/command-line/secrets*` — never stored in CloudChef D1), Workers Custom Domains (`/api/projects/:id/domains*`, `/api/command-line/domains*`), Workers Observability runtime logs (`/api/projects/:id/logs`, `/api/command-line/logs`), live app Safety & Health (`/api/projects/:id/health`), forward-commit version rollback (`/api/projects/:id/restore`), comment threads CLI (`/api/command-line/threads*`), and collaborator shares CLI (`/api/command-line/shares*`).
- `app/server-handlers/ai-edits.ts`, `app/lib/ai-connection.client.ts`, `app/components/showcase/AskGeminiPanel.client.tsx`, `app/components/settings/AiAccountCard.client.tsx`, `account-runtime/src/gemini-editor.ts`: browser-keyed "Ask Gemini" (Gemini 4 Neon) preview editing for project owners and `Can edit` collaborators — users connect via client-side OpenRouter OAuth PKCE or paste a Google AI Studio key stored strictly in browser `localStorage` (never stored in CloudChef D1, DO SQLite, or container env), preview changes live on a preview branch, and click Publish live or Discard.
- `app/server-handlers/project-shares.ts`, `app/lib/cloudflare/data/project-shares.server.ts`, `app/components/projects/ShareProjectDialog.client.tsx`, `app/routes/shared.tsx`: sharing a project by username or email (Can view, Can edit), invitations, and "Shared with you".
- `app/server-handlers/command-line.ts`, `public/cli/cloudchef`, `public/cli/SKILL.md`: the `cloudchef` CLI (`auth`, `repo`, `run`, `secret`, `domain`, `logs`, `thread`, `share`, `browse`, `api`, `config`, `skill`), device-code login, personal command-line tokens, and Smart HTTP git gateway (`/<owner>/<slug>.git/*` and `/git/<id>.git/*`).
- `app/server-handlers/github-projects.ts`, `app/lib/.server/github/`: GitHub, only as a one-time import source: App installation, repositories, single-repo read tokens, and public repositories by URL.
- `app/server-handlers/main-rewrite.ts`: the one way to replace `main`'s history, its owner's `cloudchef repo rewrite-main`.
- `app/lib/.server/cloudflare/project-repository.ts` (with `repository-wire.ts`, `repository-source.ts`, and `app/lib/zip-archive.ts`): every project's code and history in the account's Artifacts (`env.ARTIFACTS`, namespace `cloudchef`): commits, merges, forks, read tokens, ZIP archives via isomorphic-git, and streaming GitHub imports.
- `app/workflows/account-runtime-provisioning.ts`, `app/lib/.server/cloudflare/account-runtime-repository.ts`, `app/lib/.server/cloudflare/account-runtime-sweep.ts`: durable background provisioning and upgrade sweeps for the single thin per-account runtime (`cloudchef-account-<hash>`: 1 Worker + 1 `ProjectBuilder` Container app + singleton `AccountCoordinator` SQLite DO, 0 user D1 databases).
- `app/lib/cloudflare/data/posts.server.ts`, `app/server-handlers/showcase.ts`, `app/lib/.server/showcase/`, `app/lib/showcase-loaders.ts`, `app/components/showcase/`: public pages: profiles at `/<username>` and unified tabbed project pages at `/<owner>/<slug>` (App, Comments, Versions, Code, Settings), follows, likes, comment threads (`app/lib/cloudflare/data/post-threads.server.ts`, `app/components/showcase/Comments.tsx`), notifications, copies, reports, and `/reports`; screenshots run on Browser Rendering from the `cloudchef-showcase` queue, with media in `SHOWCASE_MEDIA` R2.
- `app/routes/move.tsx` (and `shopify.tsx`, `wordpress.tsx`), `app/components/move/`, `app/server-handlers/move-requests.ts`: the public page for moving a site in and its request form (`move_requests`).
- `account-runtime/src/index.ts`, `account-runtime/src/account-coordinator.ts`, `account-runtime/src/projects.ts`, `account-runtime/src/git-proxy.ts`: the per-account runtime Worker serving Artifacts git proxy, repository tree/blob/commits/archive reads, imports/uploads/forks, and build coordination (`AccountCoordinator` SQLite DO holds base container snapshots, active locks, and upgrade windows).
- `account-runtime/src/project-builder.ts`, `account-runtime/src/cf-project-build.ts`, `account-runtime/src/cf-deploy.ts`, `account-runtime/src/base-container.ts`, `app/lib/.server/cloudflare/project-build-plan.ts`, `app/lib/.server/cloudflare/deploy-api-policy.ts`: publishing, the single `cf` 1.0 path for every project (`cloudflare.config.ts` + Build Output `v1`/`v0`): each pushed commit builds in a `ProjectBuilder` container (`durable_object` scheduling policy) and deploys via `cf` in the owner's account (`main` live with `--provision=true` for owners/admins and `--provision=false` + `addedResources` checks for collaborators; other branches as previews; D1 migrations applied before deploy or immediately after auto-provisioning).
- `app/server-handlers/runtime-deployments.ts`, `app/lib/cloudflare/data/project-deployments.server.ts`: the control plane's record of each publish.
- `scripts/build-account-runtime.mjs` and `scripts/generate-artifacts.mjs`: bundles `account-runtime/` into `app/generated/account-runtime.generated.ts`.
- `scripts/ops-report.mjs`: read-only production status report.
- `migrations/` and `cloudflare.config.ts`: control-plane schema and bindings (deployed with the `cf` CLI).

## Invariants

- Product code is self-contained in this repository; do not depend on sibling repositories.
- User workloads, code, builds, and backing resources run only in the authenticated user's Cloudflare account; missing user resources fail closed. CloudChef hosts no user space in its operator's account. Exception, public-post media only (`ARCHITECTURE.md`, Account Boundary): a public project's live-site screenshot (taken by CloudChef's Browser Rendering) and its author-approved clip are stored in CloudChef's `SHOWCASE_MEDIA` R2 bucket and deleted if the post is removed, the project goes private, or the author's account is erased; no project code, data, or build output is stored or run there.
- Worker secret values and user AI API keys (OpenRouter / Google AI Studio) are never stored in CloudChef D1 or Durable Object storage; Worker secret reads/writes proxy directly to the owner's Cloudflare account, and user AI keys live strictly in the user's browser `localStorage` and in-memory for the active edit request.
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

## Cloudflare CLI

All Cloudflare work — both this repository's tooling and every user project's build/deploy — goes exclusively through
the `cf` CLI (pinned in `package.json`; `pnpm exec cf`): builds, deploys, D1 migrations, R2, and logs. Wrangler is not
used anywhere in this repository or in `ProjectBuilder`.
