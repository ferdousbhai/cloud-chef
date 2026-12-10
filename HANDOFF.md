# Handoff

Kept current and committed; only the plan ahead. The repository is public: no names of people, their projects or
spaces, no billing figures, and no unfixed security weaknesses here.

Production: see `git log`; confirm at `/api/version` after each push.

Goal: making your own software and sharing it is easy. Several people build one project together as easily as they edit
a shared document, and each person has a public page of what they made. Each person keeps their own workspace; the
project's repository in Artifacts is what they share.

Release: `pnpm run validate`, push to `main` (deploys), confirm `/api/version`; runtimes then upgrade by themselves
within about 15 minutes (or use `WORKSPACE_RUNTIME_UPGRADE_CANARY` first, per `DEVELOPMENT.md`). `pnpm run ops`
compares production runtimes with this checkout's generated runtime bundle, so any unreleased runtime change flags them
as outdated: read `ops:json`'s per-runtime versions then.

## Next

1. Try with a second account, since none of this has run for anyone but the owner:
   - A viewer's workspace (`Can view` on a shared project): Open, a question answered, a commit kept after the container
     sleeps, a branch push refused, `cloudchef suggest`, the preview built at once and Try it on the thread, Accept
     (main moved forward, and a merge commit after main changed), Decline with a reason, an offer brought up to date,
     and the role raised to Can edit mid-chat.
   - Collaborator publish restrictions (`publishesAsCollaborator`, checked against `/workers/scripts/<name>/settings`):
     a collaborator (neither the project's creator nor an account admin) publishing a version with a new binding
     (expect the failed publish to name it), then the creator's Try again.
   - A read-only `@cloudchef` run (a mention by someone who can't edit).
   - A private project's post for someone added to the project: it loads for them and is a 404 for everyone else.
   - Sharing between two accounts (and with an invited account that has no Cloudflare account of its own): accepting an
     invitation, seeding, pushing, publishing the owner's site, a viewer's History and Download, "Let them do
     everything" in Settings (`People`), and making a copy.
2. Check whether any emptied legacy space still needs deleting by hand. Scheduled maintenance (`retire-spaces.ts`)
   removes emptied non-personal spaces whose workspaces are reachable, so an emptied space that hosted managed spaces
   with a revoked connection from migration 0075 would still be skipped; ask the owner whether to delete any remaining
   one in Settings.
3. Add image classification for public post pictures, deferred by the owner as issue #154; needed before sign-up is
   promoted, and reports cover it for now. Goes in `classifyMedia` (`app/lib/.server/showcase/screenshot.ts`):
   CloudChef's own Workers AI, with a per-person daily cap.
4. Finish removing Wrangler from the project builder. CloudChef apps and `cf` projects publish with CloudChef's own `cf`
   alone (`cf-deploy.ts`), reading Build Output `v1` and `v0` (`CF_BUILD_OUTPUT_VERSIONS`). What remains:
   - Wrangler stays in `user-workspace-runtime/src/project-builder.ts` only for projects carrying a `wrangler.*` config
     of their own. To remove it: move each such project to `cloudflare.config.ts` with a build that leaves Build Output
     (the Cloudflare Vite plugin 2.0), or have the builder do so; then delete the remaining Wrangler path
     (`WRANGLER_VERSION`, `runWrangler`, the Wrangler-config seal, `deployedUrl`).
   - `builder_jobs.deploy_with` in `project-builder.ts` is unread and unwritten since `88ad8243`; drop its column
     definition and `ALTER TABLE` once a rollback past `88ad8243` is no longer wanted.
   - `LEGACY_TOLERATED_OAUTH_SCOPES` (`workers-ci.read`, `workers-ci.write` in
     `app/lib/.server/cloudflare/cloudflare-oauth-scope-manifest.ts`) is no longer requested or required and is only
     accepted on older grants; drop it once existing grants have renewed without them.
   - Current limits of `cf` project builds: a build that leaves output outside `v1` or `v0` (such as anything newer than
     `v1`), leaves both `v1` and `v0` side by side, or builds more than one Worker or a container is refused with a
     reason; previews of a project with `previewUrls: false` (or Durable Objects, where Cloudflare reports `has_preview`
     false) upload a version with no address.
5. Recheck container cost on Cloudflare's billable usage page after a week of real use to verify that the five-minute
   idle stops (`da524030`, `22dcccac`) cut idle spend. Open choice: a custom size with 4 vCPU and less than
   `standard-4`'s 12 GiB would cut warm-idle memory cost, but whether Cloudflare accepts that ratio is unverified.
   Measured on a laptop, a starter app's checks take about 9 s (build 5 s, typecheck 3 s of which `cf-typegen` is 2 s,
   lint under 1 s with Oxlint), so a smaller vCPU tier is not justified by faster tools, and running the checks side by
   side was left out because typecheck rewrites the configuration the build reads.

## Not yet tried live

- A GitHub import from start to finish on CloudChef's builder (publishing to its config's Worker name, or a suffixed
  name when that Worker exists, plus the card's "use that Worker" takeover).
- A real refusal of a named AI Gateway provider key falling back to `default` and then Workers AI (remembered per chat
  for an hour).
- A clip in a real workspace; the first chat-made app's publish.
- A post page's redirect from an old name: check it the first time a public project is renamed.
- `cf` read and change through the proxy with the real CLI; WebMCP in a real browser.
- "Someone you follow posted" (`announcePost`, from `projectPublished`): watch the first real public post by someone
  with followers; a new account's first-day post is announced only by a later publish.
- A commit whose save failed, saved before the idle stop (`workspace_git_save_failed` in the account's own Workers
  Logs when it can't be).
- CloudChef's long thread replies: the next `@cloudchef` answer over 1,000 characters should show whole.

## Known gaps

- Offered changes build a preview from `suggested-<n>` using the project's live data (owner agreed, 2026-11-19). The
  offer shows its message, not the prompts behind it (chats stay in their person's account). The branch is removed on
  Accept and when the thread is closed on the post's page, not when the builder closes it from a chat. Merges work by
  whole files, so a file both sides changed goes back to the person who offered it. A suggestion from a copy has no
  Accept (its commit is in another repository), and only public copies suggest (the owner agreed a private copy may
  too; not built, since viewers no longer need a copy). A project never published has no post, so it can't be offered a
  change.
- The browser bundle is close to the 1,110 KB brotli budget in `bundle:check` (about 1,103 KB brotli); the next UI
  addition may need room made or the budget raised (owner's call).
- Public pages still lack the "…is now on your page" tip and a warning page before opening a reported site.
- Site pictures still show cookie banners that are not marked as dialogs (`dialog`, `[role=dialog]`,
  `[role=alertdialog]`, `[aria-modal=true]`).
- For clips, the agent isn't told whether the person approved, undecided drafts never expire, `/reports` shows only a
  post's screenshot, the caption box blends into very dark sites, and the phone chat card shows two play buttons.
- Presence open choices: live-visitor faces on project cards (cards already show who is on a project, while live
  visitors would need a cheap `GET /api/projects/presence`), "working with CloudChef" only while that person's browser
  is open, and "Live" in History inferred from the newest successful main publish so a dashboard rollback isn't
  noticed.
- Workspace programs people install don't survive container sleeps. Rolling back from `durable_object` scheduling needs
  deleting each runtime's two container applications after deploying the previous release
  (`pnpm run rollback:workspace-containers`).
- Waiting on upstream fixes:
  - `picomatch` advisory `GHSA-fc5q-39xc-vjpf` is in `audit.ignore` in both `pnpm-workspace.yaml` and
    `template/pnpm-workspace.yaml` (`picomatch@4.0.7`); drop it once a patched release ships.
  - `sprintf-js` advisory `GHSA-hp3w-g68c-fv3c` is in `audit.ignore` in `pnpm-workspace.yaml` (`sprintf-js@1.1.3`,
    reaching only `just-bash`'s `printf` builtin which CloudChef doesn't import); drop it once patched.
  - `@cloudflare/computer@0.11.5` carries a local patch (`patches/@cloudflare__computer@0.11.5.patch`, lowering
    `PROBE_BATCH` from 100 to 64 for Durable Object SQLite's bind-variable limit); drop it once upstream fixes it.
  - Pi upstream issue `earendil-works/pi#11557` (hand off and keep the run going) is open; switch to it when shipped.

## Watch out

- `org_projects` is referenced by eleven other tables (`org_project_access`, `project_deployments`,
  `project_main_pushes`, `project_main_rewrites`, `project_visits`, `project_invitations`, `project_slug_redirects`,
  `posts`, `post_comments`, `pending_copies`, `notifications`) and by itself (`copied_from`): any rebuild of
  `org_projects` must step them all aside. `'draft'` stays in its `created_from` CHECK until then.
- `organizations.managed_host_org_id` stays (SQLite cannot drop a foreign-key column in place), fenced by 0075's
  triggers (`organizations_no_managed_space_insert`, `organizations_no_managed_space_update`).
- Migration 0074's two rollout triggers (`cloudflare_connections_personal_space_during_rollout`,
  `org_projects_space_during_rollout`) stay because test fixtures still insert `cloudflare_connections` with `user_id`
  or `org_projects` without `org_id` (dropping them broke 89 tests), and `organization_members.drafts_allowed` stays
  unread because 0074's trigger writes it.

## Later

Explore's order favours the people a person follows once there are enough posts that newest-first no longer serves
(owner, 2026-11-26; `docs/DECISIONS.md`, No feed page); search and suggested people after that.

Video beyond clips: a page recording (rrweb, replayed in a locked-down frame) may follow.

Not planned now: templates and a TanStack Start blank project, GitHub mirror, team sign-in for generated apps, app
inbox, health digests, one shared workspace per project.
