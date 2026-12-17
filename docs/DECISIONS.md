# Architecture experiment decisions

Experiment and review conclusions that still constrain the product.

## Container provisioning

Builder containers run on `standard-4` (`app/lib/.server/cloudflare/project-workspace-container-policy.ts`), asked
for at each start under the `durable_object` scheduling policy, which takes no instance limit. The tier is chosen because the slow steps a user
waits on (`pnpm install`, `tsc`, Vite) are CPU-bound and container CPU is billed on active use, so more cores
finish the same work for the same CPU cost; the cost is a larger warm container while idle. No measurements compare
tiers, so capacity is not a benchmark conclusion.

The containers start from Cloudflare's managed `cloudflare/debian-trixie` image, set up once per runtime and kept as
its base snapshot, rather than from an image of CloudChef's own: on 2026-10-29 the owner declined publishing one to
Docker Hub, the `durable_object` policy pulls from no public registry, and Cloudflare's registry is private to each
account. The owner also decided that the container keeps direct internet access (`enableInternet: true`), with only
CloudChef's own hosts (`git.internal`, `cloudflare-api.internal`) intercepted.

Plain HTML sites use no container (2026-12-17): there is nothing to install or build, so the runtime Worker uploads
their files itself with the requests `cf deploy --prebuilt` sends for an assets-only Worker.

## Building in the member's browser tab

Owner, 2026-12-17: build web apps in the browser where possible, with no container on our side; the container stays for
the rest. A site or server app that Vite alone builds is built in the open project page of someone who may publish it
(`buildsInTab` in `project-build-plan.ts` says which). Choices that are easy to undo by mistake:

- **The project's code is untrusted in the member's own browser.** It runs in an `<iframe sandbox="allow-scripts">`
  whose own policy lets it load nothing but blobs, so it has no cookies, no stored data, and no network. The page
  fetches packages for it, through a worker that can reach only the npm registry. `Document-Isolation-Policy` gives
  that frame the shared memory the WebAssembly tools need without isolating the whole site; only Chromium has it.
- **The tab is never waited for on trust.** A build waits only while the tab keeps asking, two minutes at most, and after
  a tab failed, the project's next builds skip tabs for an hour.
- **The output is compared, not assumed.** On 2026-12-17 Vue, Svelte, and React with Tailwind came out byte for byte as
  from Vite on Linux with the same Rolldown. The tab always uses the Rolldown version in our `package.json`, whatever the
  project's lockfile says.
- **Type checks are left out** (`tsc -b && vite build`), and the publish log says so.
- **Server apps go through the same gate as `cf`.** The runtime sends a tab's Worker itself, as the requests `cf deploy`
  makes, recorded and compared on 2026-12-17 with four TanStack Start apps: the same settings and modules, and the same
  pages from both builds. Every request passes `decideDeployApi`, so a tab's build can reach nothing a container's can't.
  Settings we have not compared (Durable Objects, Workflows, queues, schedules, several Workers) go to the container.
- **The gate tells `cf` that the runtime's own uploads are `cf`'s** (`ownUploadsAsCf`): `cf` refuses to replace a Worker
  last changed through the API, so a project could not go from a tab's build to a container's. Not `--force`: previews
  have no such flag, and `cf` should still stop at what someone changed in Cloudflare's dashboard.
- **The live client sites stay on the build machine** until the owner says otherwise: `BUILD_MACHINE_PROJECT_IDS`.
- **The runtime makes a project's D1, KV and R2 itself**, for container builds too: Build Output has no name for a KV
  binding, so `cf` made one under a name our isolation refuses, and no project with the KV add-on could publish.

## Reading a whole commit in one request

Each read through the Artifacts binding is a round trip of up to half a second, and a Worker has six requests waiting at
most. On 2026-12-14 publishing spent 55 to 170 seconds reading files one at a time for the secret scan before its build
began; six at once still took 22 seconds for 319 files. `ProjectRepositories.withCommit` therefore fetches the commit as
git does, at a depth of one, and reads it from memory. A commit over 24 MB packed is read file by file, so a time limit
on the scan must leave room for that: an incomplete scan stops a public project from publishing.

## Publishing with ProjectBuilder instead of Workers Builds

Checked on 2026-10-29: Workers Builds cannot be connected to a Cloudflare Artifacts repository through Cloudflare's API,
so every project publishes through CloudChef's own `ProjectBuilder` rather than Workers Builds. The API's repository
connection (`PUT /accounts/{account_id}/builds/repos/connections`) and Worker build configuration
(`POST /accounts/{account_id}/builds/workers`) accept `provider_type` `github`, `gitlab`, `gitlab_internal`, and
`origin` only (checked against Cloudflare's OpenAPI schema and `cf builds repos connections upsert`). Reading a
dashboard-created trigger reports `provider_type: "cloudflare_artifacts"`, but that value is undocumented and rejected
for writes, and CloudChef does not call undocumented values. Connecting Artifacts in the dashboard would block a chat's
first publish on a manual step. Recheck when `cloudflare_artifacts` (or another Artifacts provider) is supported in the
Builds API's `provider_type` enum.

## CloudChef managed hosting & per-project isolation (2026-12-13)

Owner, 2026-12-13: CloudChef is no longer a Bring-Your-Own-Cloudflare (BYOC) product. Users sign in with Google OAuth
only and never connect a cloud account. Code storage, builds, and live deployments run internally on CloudChef's own
infrastructure behind a provider-agnostic `HostingProvider` abstraction (`app/lib/.server/hosting/`), starting with
our own Cloudflare platform runtime and designed to plug in Google Cloud Run or other providers next.

Why the earlier Nov 2026 managed-spaces experiment failed — and how this architecture fixes it by construction:

- In Nov 2026, user projects supplied raw `cloudflare.config.ts` and only `cloudchef*` resource names were blocked,
  allowing one tenant to reference another tenant's D1/KV/R2/Queue/Worker or run SQL on another database.
- Now every managed deployment runs under `managedIsolation` (`deployTenantIsolationCheck`, `isDatabaseAllowedForProject`,
  `managedWorkerName`, `scopeConfigResourcesForProject`):
  1. New projects receive deterministic, globally unique deployment names (`cc-<slug>-<id8>`, enforced by
     `idx_org_projects_deploy_worker_global`).
  2. Cross-project service bindings, foreign Durable Objects, tail consumers, and unscoped account-wide bindings
     (`send_email`, `ai`, `browser`, etc.) are refused on new tenant apps.
  3. Every new D1 database, KV namespace, R2 bucket, Queue, or Workflow must carry the project's unique `p-<id12>-`
     prefix; D1 SQL migrations are refused for any database not owned by that project (existing pre-pivot projects keep
     their already-bound live Worker resources grandfathered exclusively to those exact projects).
  4. Operator Cloudflare DNS zones are never exposed to non-operator users, and user account deletion never revokes
     platform credentials or deletes the shared platform runtime.
  5. Users deploy zero-config static HTML / standard web apps or provider-agnostic `cloudchef.json` without ever
     touching raw cloud resource IDs.

## Earlier BYOC notes (superseded 2026-12-13)

From 2026-11-21 to 2026-11-25 CloudChef sold subscriptions to spaces that built in the operator's own Cloudflare
account, for people with no account of their own. It was withdrawn. A subscriber's published Worker ran in that
account, and the deploy policy (`app/lib/.server/cloudflare/deploy-api-policy.ts`) keeps a project only from
resources named for CloudChef, so it could bind any other database, bucket, queue or Worker there, and run SQL on any
other D1 database while publishing. Cloudflare's Tenant API, which would give each space an account of its own, is
closed to new participants (asked 2026-11-23). A space builds only in a Cloudflare account its own admins connected;
someone without one is invited into a space by a person who trusts them with that account. Migration 0075 closed the
spaces made in those days. Reconsider only with an account per space.

## A collaborator works with what the project already has

Decided by the owner on 2026-11-25. Anyone may sign up (Cloudflare, Google or an emailed link), and an account with
no Cloudflare account of its own and no project it was added to can only look, follow, like and comment: it has no
workspace, container or model. Someone a creator adds to a project builds in the creator's account and uses the
project's resources there, and adds none. A publish is a collaborator's when it runs for anyone who neither made the
project nor is an admin of its space (`publishesAsCollaborator` in `app/lib/cloudflare/data/org-projects.server.ts`,
kept as `project_deployments.restricted`), and so is the preview of a change someone offered, whoever's reading of
the thread built it. The builder holds such a publish to what the project's live Worker already uses, read from
Cloudflare when it uploads (`addedResources` in `deploy-api-policy.ts`): no new database, namespace or bucket, no
SQL on a database the Worker doesn't bind, and no binding the Worker doesn't have, Workers AI, Browser Rendering and
sending email among them. A starter app's own database, storage and cache are found, never made. What a version adds
is said on the failed publish, and its creator or an admin publishes it by trying that publish again, which is the
approval; there is no separate request. The control plane gives the account's authorization for a collaborator's
publish only to a runtime that says it holds it so.

Since 2026-11-27 every project is published by CloudChef's own builder, so this covers all of them.

## One way to be on someone else's project

Decided by the owner on 2026-11-25, to make CloudChef read like a successor to GitHub for people who don't write
code: an owner, and the people the owner adds to a project. Until then there were three overlapping ways (an admin
of a space, a member invited into it, and someone a project was shared with who worked on it from a Cloudflare
account of their own), each with a different answer to whose account pays and where a publish goes. Now sharing a
project is the one way in: it adds the person to that project, in the project's own Cloudflare account, which pays
for their workspace and model whether or not they have an account of their own. A space is only the plumbing for
that (who may run a workspace in an account); nobody is asked to think about one. Migration 0078 moved the shares
made before into their projects' accounts.

The owner also decided, the same day: no new spaces are made beside a person's own ("New space" is gone; the ones
there are carry on); the space invite, its `/join` page and "may start apps of their own" are gone, so only a
space's admins start projects in it; and there is no third level beside view and edit: someone trusted with the
account comes in through a project and is made an admin in Settings.

On 2026-11-26 the owner had the rest of the space idea removed from what people see: no switcher (home is the
person's own account, and a shared project opens in its owner's), Settings lists People, each project's card shows
who is on it as faces, and migration 0081 folds a space made beside a person's own, in the same Cloudflare account,
into their own. Chats are kept per workspace, so those of a folded space's projects stay with the old space until
it is deleted; the projects' code and history are untouched.

The same day the owner had the leftovers go too, not be deleted by hand: scheduled maintenance removes a space made
beside a person's own once it has no project, with its people's workspaces (`retire-spaces.ts`); an account is no
longer renamed, a person's own is "Personal" to them (`workspaceName`) and "<first name>’s account" to the people on its
projects (`spaceNameFor`, migration 0082), and ending it is "Disconnect Cloudflare". `organizations` and
`organization_members` stay as the record of each connected account and who works in it; only their names say space.

## No feed or Explore page

Owner, 2026-11-26: `/feed` (posts of the people you follow) is removed.
Owner, 2026-12-11: the homepage feed and `/explore` are removed as well. Signed-out visitors at `/` see the sign-in card directly, signed-in users go straight to their apps, and public sharing lives on user pages (`/<username>`) and project pages (`/<owner>/<slug>`). The authenticated CLI endpoint `/api/explore` stays for `cloudchef repo list --public` and public repo lookup.
