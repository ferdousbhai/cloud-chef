# CloudChef

A place to make your own software and share it: a person describes what they want, the builder agent makes it in
their own Cloudflare account, and they use it, build it with others, and post it for anyone to try and copy. Every
change should make making, using or sharing easier.

This repository holds the Cloudflare control plane, builder agent, user-owned workspace runtime, and
generated-application template.

## Code index

- `app/server.ts`: control-plane Worker dispatch and scheduled maintenance.
- `app/lib/.server/auth.ts`, `app/server-handlers/email-auth.ts`, `app/server-handlers/google-auth.ts`, `app/components/SignInPrompt.tsx`: sessions and sign-in (Google or an emailed link for anyone, Cloudflare for accounts made with it), the username asked for first, and choosing where to build (their own Cloudflare account, or a project someone shares with them); a session's context is the connection it builds in.
- `app/lib/sign-in-account-notice.ts`, `app/components/ProveAddressAfterCloudflare.tsx`: a Google or emailed-link sign-in whose address an account made with Cloudflare already carries makes no second account; the person signs in with Cloudflare and the address is proven on that account.
- `app/lib/cloudflare/data/organization-access.server.ts`, `app/lib/cloudflare/data/organizations.server.ts`, `app/server-handlers/organizations.ts`, `app/components/settings/OrganizationsCard.client.tsx`, `app/lib/workspace-name.ts`, `app/lib/.server/cloudflare/retire-spaces.ts`: spaces: every place a person builds is an organization with the people in it and one Cloudflare connection. A person's own Cloudflare account is a space with `personal_user_id` (made when they first sign in with Cloudflare), called Personal to them and `<first name>’s account` to collaborators, and no new non-personal spaces are created (emptied legacy ones are retired by scheduled maintenance); people join via a shared project, admins pause, remove, or promote them, and `canUseConnection` is the single check for connection access.
- `app/server-handlers/projects.ts`, `app/server-handlers/runtime-projects.ts`, `app/lib/cloudflare/data/org-projects.server.ts`: projects kept in Cloudflare Artifacts, one-time imports from GitHub or an uploaded ZIP (`app/lib/.server/cloudflare/zip-extract.ts`), members' view/edit roles, and the runtime's open, imported, build-status, and site calls.
- `app/server-handlers/project-shares.ts`, `app/lib/cloudflare/data/project-shares.server.ts`, `app/components/projects/ShareProjectDialog.client.tsx`, `app/routes/shared.tsx`: sharing a project by username or email (Can view, Can edit), which adds the person to it in the project's own Cloudflare account, invitations, and "Shared with you".
- `app/server-handlers/runtime-shared.ts`, `app/lib/.server/cloudflare/shared-project.ts`: a workspace's reads of a project its own repositories do not give it (a public one in another account, or one its person may only view), checked by the control plane and answered by a runtime in the project's account (`handleSharedProjectRequest`).
- `app/server-handlers/project-presence.ts`, `app/lib/cloudflare/data/project-presence.server.ts`, `app/lib/cloudflare/project-presence.client.ts`: who has a project open now (faces beside its name in the header) and what others changed since your last visit (a closable tip), kept as metadata only in `project_visits`; the History dialog's "Published by" and Live come from `GET /api/projects/<id>/main-changes`.
- `app/server-handlers/github-projects.ts`, `app/lib/.server/github/`: GitHub, only as an import source: the App installation (personal or team) and its repositories, one-repository read tokens, and public repositories read by address.
- `app/agents/linked-project-workspace.ts`, `app/agents/linked-project-build.ts`, `app/lib/.server/cloudflare/linked-project-client.ts`: a workspace opened from a project: seeding from its repository, the background watch of the build of what it pushes, and the runtime's `runtime-projects/*` calls.
- `app/lib/.server/cloudflare/cloudflare-api-proxy.ts`, `user-workspace-runtime/src/cloudflare-api-proxy.ts`: `cf` in the workspace container: the `cloudflare-api.internal` proxy that adds the account's authorization outside the container, sends reads, holds each change an agent command asks for until the person approves it in the chat (`app/agents/builder-cloudflare-execution.ts`), sends a change typed in the person's own terminal at once, and files a team member's changes for the team's admins (`app/lib/.server/cloudflare/team-cloudflare-approvals.ts`).
- `app/lib/.server/cloudflare/git-proxy.ts`, `user-workspace-runtime/src/git-proxy.ts`, `user-workspace-runtime/src/container-toolchain.ts`: git in the workspace container: its history set up on the container's own disk, and the `git.internal` remote the runtime's proxy answers with a short-lived token after checking access.
- `app/server-handlers/main-rewrite.ts`: the one way to replace main's history, its owner's `cloudchef repo rewrite-main`.
- `app/lib/.server/cloudflare/project-repository.ts` (with `repository-wire.ts`, `repository-source.ts`, and `app/lib/zip-archive.ts`): every project's code and history in the account's Artifacts (`env.ARTIFACTS`, namespace `cloudchef`): commits, merges, forks, read tokens for a copy's import, and ZIPs written with isomorphic-git in memory, plus imports that stream a GitHub branch's pack straight into a push (`repository-source.ts`).
- `app/lib/cloudflare/data/projects.server.ts`: the browser's `projects.*` data operations and `GET /v1/projects/archive`.
- `app/workflows/user-workspace-runtime-provisioning.ts`: durable background provisioning of user workspace runtimes.
- `app/lib/cloudflare/data/posts.server.ts`, `app/server-handlers/showcase.ts`, `app/lib/.server/showcase/`, `app/lib/showcase-loaders.ts`, `app/components/showcase/`: public pages and Explore: pages at `/<username>` and posts at `/<owner>/<slug>` (a public project's server-rendered for anyone; a private project's, without pictures, only for people who may view it, fetched by the browser), `/explore` (everyone's posts, or filtered to people someone follows), follows (which notify a follower of a new post), likes, comments, notifications, copies waiting for a space, reports, and `/reports`; a post is created only by `projectPublished` (`jobs.ts`) from `recordProductionPublish`'s answer; screenshots run on Browser Rendering from the `cloudchef-showcase` queue, with media in CloudChef's own R2 (`SHOWCASE_MEDIA`, served at `/media/<id>`).
- `app/lib/cloudflare/data/post-threads.server.ts`, `app/lib/cloudflare/data/thread-runs.server.ts`, `app/components/showcase/Comments.tsx`, `app/components/showcase/CopiesDialog.tsx`, `app/lib/.server/showcase/mention-runs.ts`, `app/server-handlers/runtime-comments.ts`, `app/server-handlers/threads-went-live.ts`, `app/agents/builder-mentions.ts`, `user-workspace-runtime/src/comments-proxy.ts`, `user-workspace-runtime/src/mention-start.ts`: comment threads in place of issues (`docs/proposals/comment-threads.md`): each top-level comment on a post starts a numbered thread with replies (open, on its way, or closed with a reason), pinned, locked, and followed; suggestions from public copies; `@cloudchef` runs in the asker's own space (full or read-only, started without the browser) whose final message is the reply; `cloudchef comments` in the container; changes offered by a viewer with `cloudchef suggest` and accepted (`mergeIntoMain`) or declined on the thread; on-its-way threads closed when a publish includes their change (`ancestors`, checked in the project's account).
- `app/lib/reel.ts`, `app/lib/reel-files.ts`, `app/components/showcase/ReelPlayer.tsx`, `app/agents/builder-reels.ts`, `app/components/chat/ChatReels.tsx`, `user-workspace-runtime/src/reel-proxy.ts`, `app/server-handlers/runtime-reels.ts`, `app/lib/guidance/post-clip/SKILL.md`: a post's clip ("stills with motion"): the agent's screenshots of the live site and `cloudchef reel`, the timeline and spoken lines made in the person's account, Approve / Not now in the chat, and CloudChef's own player.
- `app/routes/move.tsx` (and `shopify.tsx`, `wordpress.tsx`), `app/components/move/`, `app/server-handlers/move-requests.ts`, `app/lib/move-requests.ts`: the public page for moving a site in (`docs/proposals/move-in.md`) and its request form: one row per person and site address in `move_requests`, read with `pnpm run ops`.
- `app/agents/conversation-agent.ts`: the builder: a conversation's turns on pi-durable through the Agents SDK's `PiHarness` (Stop, messages sent during a run, handoff near the context limit, recovery); `app/agents/builder-pi.ts` holds its extension, settings, and chat stream to the browser; `app/agents/builder-chat-view.ts` derives the chat from the transcript.
- `app/lib/.server/llm/`: model and tool orchestration; `pi-model-catalog.ts` selects offered models (Pi's catalogs), `pi-ai-models.ts` talks to them (Workers AI binding or a provider through the account's AI Gateway), `builder-models.ts` adapts them as pi-ai `Models`, `builder-tools.ts` exposes the four tools as pi-durable tools, and `handoff.ts` generates the handoff note.
- `app/server-handlers/model-settings.ts`, `app/lib/.server/cloudflare/ai-gateway-keys.ts`: Settings, Models: the account's default model and its own provider keys (BYOK) on its AI Gateway; providers are `GATEWAY_PROVIDERS` in `app/lib/workers-ai-model.ts`.
- `app/lib/.server/llm/builder-skills.ts`: the agent's skills: CloudChef's `project-stack` and `post-clip` plus Cloudflare's official skills, vendored from github.com/cloudflare/skills into `app/lib/.server/llm/skills/cloudflare-skills.vendored.ts` (update with `pnpm run skills:sync`).
- `app/components/chat/Chat.tsx`: chat surface; `app/components/chat/useConversationAgentChat.ts` connects it to the agent (chat frames in, messages and Stop out).
- `app/lib/stores/workbench.client.ts` and `app/lib/stores/startup/`: workspace presentation and restoration.
- `app/lib/cloudflare/data/project-thumbnails.server.ts`, `app/components/projects/SiteThumbnail.client.tsx`: a project card's picture of its live site, taken by the account's own Browser Rendering and kept in its runtime's D1.
- `app/lib/cloudflare/data.server.ts`, `app/lib/cloudflare/data/`, and `app/lib/cloudflare/data-api.ts`: authenticated persistence boundary.
- `user-workspace-runtime/src/project-builder.ts`, `user-workspace-runtime/src/app-build.ts`, `user-workspace-runtime/src/cf-project-build.ts`, `user-workspace-runtime/src/cf-deploy.ts`, `app/lib/.server/cloudflare/project-build-plan.ts`, `app/lib/.server/cloudflare/deploy-api-policy.ts`: publishing, the single path for every project (a chat's app, a GitHub import, an uploaded ZIP, or a push from a computer; a Wrangler project, a `cf` project, or CloudChef's starter): each pushed commit builds and deploys in the person's account (main goes live, another branch makes a preview), creating starter resources and applying migrations.
- `app/server-handlers/runtime-deployments.ts`, `app/lib/cloudflare/data/project-deployments.server.ts`: the control plane's record of each publish (`recordProductionPublish` in `org-projects.server.ts` records what went live).
- `cloudchef-agent/`: shared prompts, protocol types, parsers, and tool schemas.
- `user-workspace-runtime/src/index.ts` and `user-workspace-runtime/src/protocol.ts`: project storage, validation, and browser protocol.
- `user-workspace-runtime/src/computer-sandbox.ts`, `base-container.ts`, `container-process.ts`, `workspace-terminal.ts`: the workspace container on the `durable_object` scheduling policy (Computer's `ContainerBackend` through CloudChef's own host on the Container API): Cloudflare's managed image set up once per runtime and kept as its base snapshot for later starts; provisioning migrates platform-scheduled applications inside the upgrade window (`ensureWorkspaceRuntimeContainer` in `app/lib/.server/cloudflare/user-account-api.ts`), gated by the canary (`app/lib/.server/cloudflare/user-workspace-runtime-rollout.ts`).
- `template/`: generated application source and security migrations.
- `make-bootstrap-snapshot.js` and `scripts/verify-template.mjs`: template artifact generation and verification.
- `scripts/ops-report.mjs`: read-only production status report.
- `scripts/ops-session.mjs`: read-only reconstruction of one member's recent session (`ops:session`).
- `migrations/` and `cloudflare.config.ts`: control-plane schema and bindings (deployed with the `cf` CLI).

## Invariants

- Product code is self-contained in this repository; do not depend on sibling repositories.
- User workloads, backing resources, and inference run only in the authenticated user's Cloudflare account; missing user resources fail closed. A space's members build in the space's account, and CloudChef hosts no space in its operator's account. Exception, public-post media only (`ARCHITECTURE.md`, Account Boundary): a public project's live-site screenshot (taken by CloudChef's Browser Rendering) and its author-approved clip are stored in CloudChef's `SHOWCASE_MEDIA` R2 bucket and deleted if the post is removed, the project goes private, or the author's account is erased; no project code, data, chat, or build output is stored or run there.
- Every new top-level page is added to `RESERVED` in `app/lib/usernames.ts` first: people's pages are at `/<username>`.
- Do not hand-edit generated route trees, Worker binding types, or generated bundle modules. After changing `template/` or the workspace runtime, run `pnpm run generate:artifacts`.

## Commands

```sh
pnpm run validate
pnpm run ops
pnpm run ops:json
pnpm run ops:session <chat id | user email | user id> [--json] [--full]
```

The ops commands read production state through the operator's `cf` CLI login (`cf auth login`, or
`CLOUDFLARE_API_TOKEN`) and must remain read-only. What each one reads is described under Platform Status in
DEVELOPMENT.md.

## Cloudflare CLI

Cloudflare work in this repository goes through the `cf` CLI alone (pinned in package.json; `pnpm exec cf`):
builds, deploys and their logs, secrets, D1 (local migrations too), R2, Tunnels and network routes. Wrangler is not
a command, a config file or a dependency here: the Worker's settings are `cloudflare.config.ts`, the build is
`vite build` with `@cloudflare/vite-plugin` (Build Output in `.cloudflare/output/v1`), the deploy is
`cf deploy --prebuilt`, and `@cloudflare/vitest-plugin` reads `cloudflare.config.ts` itself. Find commands with
`cf cli search "<what you want to do>"`, then check `<command> --help`; use the dashboard only where `cf` has no
command.

One exception, in the product and not in this repository's tooling: the ProjectBuilder publishes an app and a `cf`
project with its own `cf` (`cf-deploy.ts`), and a project that carries a Wrangler config of its own with a Wrangler it
installs in the build container (`WRANGLER_VERSION` in `user-workspace-runtime/src/project-builder.ts`), because `cf`
has no bundler for it. What is left of the move is HANDOFF.md's item 4.
