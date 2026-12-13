# CloudChef

CloudChef is a visual, friendly alternative to GitHub where your code and live deployments live together—built for the
generation that grew up on Instagram, and powered by your local AI coding agents (Antigravity, Claude Code, Codex, and
any agent harness via the built-in `cloudchef` skill and CLI).

Sign in with Google, build locally with your AI, and push with git. Any code or language saves cleanly with full
history, while static sites, standard web apps (Vite, React, Astro, Vue, Svelte, etc.), and projects with
`cloudchef.json` build and go live automatically on CloudChef's managed infrastructure (`main` live, other branches as
previews). Profiles live at `/<username>` as visual preview grids and projects live at `/<owner>/<slug>` with
interactive Live Preview, Code, Shipping, Comments, Settings, and 1-click Remixes.

Try it at [cloudchef.build](https://cloudchef.build).

## Requirements

- Node.js, at the version `.nvmrc` pins
- pnpm, at the version `packageManager` pins

## Setup

```bash
nvm use
corepack enable
pnpm install --frozen-lockfile
pnpm run validate
```

## Commands

| Command                       | Purpose                                        |
| ----------------------------- | ---------------------------------------------- |
| `pnpm run validate`           | Run the complete repository validation         |
| `pnpm run build`              | Build the root Worker application              |
| `pnpm run generate:artifacts` | Rebuild the bundled `account-runtime` artifact |
| `pnpm run sbom:production`    | Print a reproducible production SPDX SBOM      |
| `pnpm run ops`                | Report the operational state of production     |

Use [AGENTS.md](AGENTS.md) as the source index, [ARCHITECTURE.md](ARCHITECTURE.md) for runtime and isolation
boundaries, and [DEVELOPMENT.md](DEVELOPMENT.md) for contributor workflows.

## Contributing and Security

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Report suspected vulnerabilities privately as
described in [SECURITY.md](SECURITY.md).

CloudChef is licensed under the [Apache License 2.0](LICENSE); retained third-party notices are in [NOTICE](NOTICE) and
[THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).
