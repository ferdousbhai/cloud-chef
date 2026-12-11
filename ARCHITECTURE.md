# Architecture

CloudChef separates **local software creation** (in your editor / coding agent, e.g. Antigravity / Agy) from **account-owned
hosting, git storage, builds, and sharing**.

## System Overview

There are two deployed Workers plus a local CLI:

1. **Control plane (`cloudchef`, `app/`)** — runs in the CloudChef operator's Cloudflare account. Handles authentication
   (Cloudflare, Google, email links), spaces and collaborator access, encrypted OAuth token storage, Showcase
   (`/explore`, `/<username>`, `/<owner>/<slug>`), comment threads, Smart HTTP git proxying, and live Worker operations
   proxying (`secrets`, `domains`, `logs`).
2. **Per-account runtime (`cloudchef-account-<hash>`, `account-runtime/`)** — **one** thin Worker per connected
   Cloudflare account, deployed directly inside that user's own Cloudflare account:
   - `ARTIFACTS` binding (namespace `cloudchef`) — stores every project's git repository and full commit history.
   - `AccountCoordinator` singleton SQLite Durable Object — holds base container snapshots, activity heartbeats, and
     upgrade windows (replacing legacy per-user D1 databases; **0 user D1 databases**).
   - `ProjectBuilder` Container Durable Object (`durable_object` scheduling policy, `cloudflare/debian-trixie` base
     image) — builds and deploys pushed commits using `cf` 1.0 (`cloudflare.config.ts` -> Build Output `v1`/`v0`).
3. **Local CLI (`cloudchef`, `public/cli/cloudchef`)** — single zero-dependency bash script (`curl`, `git`, `bash 3.2+`)
   used by humans and local coding agents to clone, create, push, fork, watch builds, manage Worker secrets and custom
   domains, read runtime logs, manage threads, and share projects.

## Account Boundary

- Every project's git repository, build container, deployed Worker, D1/KV/R2/Queue/Workflow resources, secrets, custom
  domains, and runtime logs live strictly inside the **project owner's own Cloudflare account**.
- CloudChef's operator account holds only control-plane metadata (users, spaces, project pointers, deployment records,
  posts, comment threads) and **public-post media only** (`SHOWCASE_MEDIA` R2 bucket for public screenshots and
  author-approved clips, deleted if the post is removed, the project goes private, or the author's account is erased).
- Worker secret values are never persisted in CloudChef; secret operations proxy directly to Cloudflare's Workers
  Secrets API in the owner's account and return names only.

## Authentication, Spaces, and Access

- Anyone can sign in with Google, an emailed link, or Cloudflare.
- Every place a person ships is a **space** (`organizations` + one `cloudflare_connections` row). Connecting a
  Cloudflare account creates a personal space (`personal_user_id`), called "Personal" to its owner and `<first name>'s
account` to collaborators.
- Collaborators join a project via username or email invitation (`org_project_access`, roles `view` or `edit`), building
  in the project owner's Cloudflare account without needing a Cloudflare account of their own.
- `canUseConnection` (`app/lib/cloudflare/data/organization-access.server.ts`) is the single gate for connection access;
  `requireManagedProject` gates owner/admin actions (visibility, rename, sharing, secrets, custom domains, delete,
  main history rewrite).

## Build and Deployment Boundary (`ProjectBuilder`)

Every deployable project uses `cloudflare.config.{ts,mts,js,mjs}` and a `package.json` `build` script producing
Cloudflare Build Output (`.cloudflare/output/{v1,v0}/workers/default/`).

Each git push runs the same deterministic pipeline inside the owner's `ProjectBuilder` container:

1. **Plan (trusted Worker):** reads `package.json` and root lockfiles from Artifacts (`buildPlan`).
2. **Fetch, Install, Build (unprivileged `build` user, zero credentials):** fetches the exact commit over the read-only
   `BuilderSourceProxy`, installs dependencies, and runs the project's `build` script.
3. **Seal (root):** kills all `build`-user processes, strips `.git` and local secret files (`.env*`, `.dev.vars*`),
   validates Build Output (`cfBuiltWorker`), strips `domains` and `fetch` routes from the sealed config, and moves the
   built Worker into `/opt/cloudchef/publish`.
4. **Migrate & Deploy (`cf` 1.0 via `DeployApiProxy`):**
   - `ProjectBuilder` opens its deploy gate only during migrate/deploy steps and forwards requests through
     `deployApiDecision` (`app/lib/.server/cloudflare/deploy-api-policy.ts`). The account's OAuth token never enters
     the container.
   - `main` runs `cf deploy --prebuilt --provision=true` for owners/admins (automatically provisioning D1, KV, R2,
     Queues, and registering Workflows, while blocking `cloudchef*` names, `DELETE`, custom domains/routes, other
     Workers, and stored-data reads) and `cf deploy --prebuilt --provision=false` for collaborators (also checked
     against `addedResources` so collaborators can only use resources already bound to the live Worker).
   - Non-`main` branches run `cf workers versions create --prebuilt --preview-alias <branch>`.
   - Single-database D1 migrations (`migrations/*.sql`) apply before deploy when the D1 ID is known (in
     `cloudflare.config.ts` or already bound on the live Worker), or immediately after `cf deploy --provision=true`
     provisions a new D1 database on first deploy.
5. **Report:** records status, live/preview URL, and Worker name on the control plane, keeping the build log inside the
   account's own `ProjectBuilder` SQLite storage.

## Unified Web UI (`/<owner>/<slug>`)

Every project lives at `/<owner>/<slug>` (its git clone URL without `.git`) with five tabs:

- **Overview** — live embedded app (when frameable) or screenshot/clip, caption, likes, Fork ("Make a copy"), Clone.
- **Code** — read-only repository file tree, file content viewer, commit history with publish states, ZIP download.
- **Deploys** — production and branch preview builds, live polling, build log modal, and Retry for editors.
- **Threads** — numbered comment threads (issues + offered-change previews with Accept/Decline).
- **Settings** (owner/admin only) — rename slug, public/private visibility, Worker secrets, custom domains, collaborator
  sharing, and project deletion (which cleans up exclusive Cloudflare resources in the owner's account).

## Runtime Upgrades

Changing `account-runtime/` changes `ACCOUNT_RUNTIME_SHA256` (`app/generated/account-runtime.generated.ts`). Connected
accounts upgrade automatically via `AccountRuntimeProvisioningWorkflow` (triggered on demand or by the 15-minute
`sweepAccountRuntimesBestEffort` cron), coordinated through `AccountCoordinator`'s upgrade window so an active
`ProjectBuilder` deploy is never interrupted.
