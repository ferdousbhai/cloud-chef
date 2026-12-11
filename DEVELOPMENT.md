# Development

## Setup

Install the pinned Node and pnpm versions (`.nvmrc` and `packageManager`), then install dependencies:

```bash
nvm use
corepack enable
pnpm install --frozen-lockfile
```

## Run Locally

Start the local development server (Vite + `@cloudflare/vite-plugin`):

```bash
pnpm run generate
pnpm run d1:migrations:apply:local
pnpm exec vite dev
```

## Verification

Run the full validation suite before every push to `main`:

```bash
pnpm run validate
```

`pnpm run validate` runs `generate` first, then executes typecheck, unit tests (`vitest`), workerd integration tests,
`knip` (dev + prod), `oxlint` (baseline + anti-slop rule tests), Prettier check, license & dependency audit, stack &
production config checks, production Vite build, SSR smoke test, static asset check, and client bundle budget check in
parallel.

## Configuration

Control-plane Worker bindings and schedules live in `cloudflare.config.ts`. Required runtime secrets (set via `cf`, never
committed):

- `CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY`
- `CLOUDFLARE_OAUTH_CLIENT_SECRET`

OAuth scopes requested for connected Cloudflare accounts are pinned in
`app/lib/.server/cloudflare/cloudflare-oauth-scope-manifest.ts`.

## Generated Artifacts

After editing `account-runtime/`:

```bash
pnpm run generate:artifacts
```

This deterministically bundles `account-runtime/` into `app/generated/account-runtime.generated.ts`. Never hand-edit
generated route trees (`app/routeTree.gen.ts`), Worker binding types (`.cloudflare/types/index.d.ts`), or
`app/generated/account-runtime.generated.ts`.

## Builder Containers (`account-runtime/src/base-container.ts`)

`ProjectBuilder` containers start from Cloudflare's managed image `cloudflare/debian-trixie` on a `durable_object`
container application (`cloudchef-account-<hash>-builder`). The first build in an account installs git, Node (`.nvmrc`,
verified against `BASE_NODE_SHA256`), pnpm (`packageManager`), and `cf` (`devDependencies.cf`), snapshots the base
filesystem in `AccountCoordinator` SQLite storage, and restores that snapshot on subsequent builds.

Updating `.nvmrc`, `packageManager`, or `cf` requires updating the pins in `account-runtime/src/base-container.ts` and
running `pnpm run generate:artifacts`. `pnpm run verify:stack` enforces alignment.

## Upgrading Account Runtimes

Releasing a change to `account-runtime/` updates `ACCOUNT_RUNTIME_SHA256`. Outdated `account_runtimes` rows upgrade
automatically via `AccountRuntimeProvisioningWorkflow` (either on next request or during the 15-minute scheduled sweep),
waiting for `AccountCoordinator`'s upgrade window so running builds finish cleanly.

## Deployment

The `cloudchef` Worker deploys automatically from `main` via Cloudflare Workers Builds (`workers-builds.production.json`
documents the dashboard settings):

- Build command: `pnpm run workers-builds:build`
- Deploy command: `pnpm run workers-builds:deploy` (`scripts/deploy-production.mjs --workers-builds`)

The deploy script runs `pnpm run release:build`, verifies production bindings (`provision:production:check`), records a
D1 Time Travel restore bookmark (`d1:bookmark:production`), applies control-plane D1 migrations
(`d1:migrations:apply:production`), deploys with `cf deploy --prebuilt`, and probes `https://cloudchef.build/api/version`
until five consecutive responses match the pushed commit SHA.

### Failed release after migrations

Restore the D1 Time Travel bookmark printed under "Pre-migration D1 restore point" in the Workers Builds log if a
migration itself caused an issue, then promote the previous Worker version via `cf workers deployments create`:

```bash
pnpm exec cf d1 time-travel restore '<database-id>' --bookmark='<bookmark>'
```

## Platform Status

Read-only production diagnostics via the operator's `cf` login:

```bash
pnpm run ops        # Worker health, users, sessions, connected accounts, account runtime staleness, builder containers, projects, showcase, move requests
pnpm run ops:json   # structured JSON report
```

## Decisions

Experiment and review conclusions that still constrain the product are in `docs/DECISIONS.md`.
