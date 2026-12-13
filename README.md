# CloudChef

CloudChef is a place to build personalized projects, store code, and ship apps on your own Cloudflare account, designed
to work with AI coding agents (Antigravity, Claude Code, Codex, and any agent harness that reads the built-in
`cloudchef` skill and CLI).

Each project is a git repository stored in your own Cloudflare account's Artifacts. Any code or language saves cleanly
with full branch and commit history; when a project has `cloudflare.config.ts`, every push also builds and ships
automatically via `cf` inside your account (`main` live, other branches as previews). Projects live at `/<owner>/<slug>`
with Code (branches, rendered README, commit diffs, ZIP download), Shipping, Comments, Settings, and 1-click Remixes.

Try it at [cloudchef.build](https://cloudchef.build).

## Requirements

- Node.js, at the version `.nvmrc` pins
- pnpm, at the version `packageManager` pins
- A Cloudflare account for production deployment

## Setup

```bash
nvm use
corepack enable
pnpm install --frozen-lockfile
pnpm run validate
```

Production provisioning and the Cloudflare Workers Builds deployment path are documented in
[DEVELOPMENT.md](DEVELOPMENT.md).

## Commands

| Command                       | Purpose                                        |
| ----------------------------- | ---------------------------------------------- |
| `pnpm run validate`           | Run the complete repository validation         |
| `pnpm run build`              | Build the root Worker application              |
| `pnpm run generate:artifacts` | Rebuild the bundled `account-runtime` artifact |
| `pnpm run sbom:production`    | Print a reproducible production SPDX SBOM      |
| `pnpm run ops`                | Report the operational state of production     |

Use [AGENTS.md](AGENTS.md) as the source index, [ARCHITECTURE.md](ARCHITECTURE.md) for runtime boundaries, and
[DEVELOPMENT.md](DEVELOPMENT.md) for contributor workflows.

## Contributing and Security

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Report suspected vulnerabilities privately as
described in [SECURITY.md](SECURITY.md).

CloudChef began as a derivative of [Chef](https://github.com/get-convex/chef) and [bolt.diy](https://github.com/stackblitz-labs/bolt.diy),
and was re-architected around local AI coding agents and thin per-account Cloudflare runtimes. CloudChef is licensed
under the [Apache License 2.0](LICENSE); retained third-party notices are in [NOTICE](NOTICE) and
[THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).
