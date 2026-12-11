# CloudChef

CloudChef is a place to ship and share software you build locally (with coding agents like Antigravity / Agy) directly
into your own Cloudflare account. Each project is a git repository in your account's Cloudflare Artifacts, every push
builds and deploys with `cf` inside your account (`main` live, branches as previews), and public projects have their own
pages (`/<owner>/<slug>`) with App, Comments, Versions, Code, and 1-click Forks.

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
