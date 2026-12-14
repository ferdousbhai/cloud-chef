---
name: ghostbuild
description: Work on GhostBuild (ghostbuild.dev) projects from Antigravity or any other local AI coding agent via the `ghostbuild` CLI — build personalized projects, store code (any language), and ship live on GhostBuild's managed hosting (zero-config static/web apps or optional `ghostbuild.json`), list, open, create, remix, delete, manage branches, secrets, custom domains, runtime logs, comment threads, and sharing. Use when the user mentions GhostBuild or ghostbuild.dev, wants to save or ship a project on GhostBuild, or when the current folder has a git remote on ghostbuild.dev.
---

# GhostBuild (`ghostbuild` CLI)

GhostBuild (`ghostbuild.dev`) is a friendly, visual home for building personalized projects, storing code, and shipping live apps on
managed hosting—no cloud account setup required. Users sign in with Google, build locally with their AI
coding agents, and push with git. Any language or code-only project saves cleanly, while static HTML sites, web apps
(Vite, React, Astro, Vue, Svelte, Next static export, etc.), and projects with `ghostbuild.json` build and go live
automatically on every push (`main` live, other branches as previews). Run `ghostbuild help` for every command, and pass
`--json` on list/view commands when you want machine-readable JSON.

## How to talk to the user

- Use plain, everyday words instead of git, GitHub, or cloud-infrastructure jargon unless the user asks for technical details:
  - Say **project** (not repository/repo), **remix** (not fork), **ship / put live** (not deploy), **comments** (not issues).
- Never mention internal hosting providers to the user—GhostBuild handles hosting automatically.
- Handle git commands, branches, and `ghostbuild` CLI calls yourself; report outcomes clearly (e.g., project link, live URL, or preview URL).

## Setup (handle automatically)

- If `ghostbuild` is not installed yet, run `curl -fsSL https://ghostbuild.dev/install.sh | bash` and put `$HOME/.local/bin` on `PATH` for this session (this also installs the skill for Antigravity, Claude Code, Codex, OpenCode, and other harnesses).
- If not signed in (`ghostbuild auth status` fails), run `ghostbuild auth login` and tell the user in one short sentence to sign in with Google and click **Approve connection** in the browser tab that just opened.
- Hosting on GhostBuild requires an invited account or a hosting plan (Starter $5/mo for up to 3 static/lightweight apps, Pro $20/mo for up to 20 projects with database/storage/KV add-ons — manage in Settings or `/pricing`). Anyone signed in with Google can explore, like, follow, comment, and collaborate on shared projects.

## Storing code projects & shipping live

- A project is named `owner/name`, like `ferdous/palette-studio`, its page is
  `https://ghostbuild.dev/owner/name`, and its git address is `https://ghostbuild.dev/owner/name.git`.
- Shipped apps go live on their own isolated URL (`https://<app>.ghostbuild.dev`) with an automatic cover preview.
- **Zero-config web apps**:
  - Pure static sites (`index.html` at the project root) ship live immediately with zero config or build step.
  - Standard web frameworks (`package.json` with a `build` script + Vite/React/Astro/Vue/Svelte/etc. producing `dist`, `build`, `out`, `public`, or `_site`) build and go live automatically on push.
- **Optional `ghostbuild.json`** (for custom build/output, server entrypoints, or managed add-ons):
  - `{ "output": "dist", "build": "pnpm run build", "spa": true }` for custom static sites.
  - `{ "entry": "src/index.ts", "output": "dist", "database": true, "storage": true, "kv": true }` for JS/TS server apps with isolated project-scoped database (`DB`), storage (`STORAGE`), or KV (`KV`) bindings (SQL files in `migrations/*.sql` apply automatically).
  - `{ "deploy": false }` to explicitly keep a web repo code-only.
- **Code-only projects**: any folder or codebase (Python, Go, Rust, docs, scripts, libraries) saves cleanly with zero builds.
- Pushing to `main` ships the live site; pushing any other branch creates a preview URL without touching the live site.
- `ghostbuild repo list [--json]` lists projects you can use (`--public` lists everyone's public projects).
- `ghostbuild repo view [OWNER/NAME] [--json]` inspects one project.
- `ghostbuild repo clone OWNER/NAME [DIR]` clones into `~/Code/OWNER/NAME` by default (change with `ghostbuild config set clone-dir PATH`).
- `ghostbuild repo create NAME --push` inside a git repo creates a new GhostBuild project with its full history, adds the
  `ghostbuild` remote, and pushes to `main`. Without `--push` it creates an empty project. On a folder without git
  commits, it uploads the files as the first save. Flags: `--remote NAME`, `--account ACCOUNT`, `--source DIR`.
- `ghostbuild repo edit OWNER/NAME --visibility public|private` changes visibility. Making a project public requires
  `--accept-visibility-change-consequences` when non-interactive — ask the user first, since anyone on the web can then
  view, try, and remix the project.
- `ghostbuild repo rename NEW-NAME [-R OWNER/NAME]` renames the project and updates local git remotes (old links keep
  redirecting). Needs `--yes` when non-interactive — ask the user first.
- `ghostbuild repo delete [OWNER/NAME] [--yes]` permanently deletes the project, its code, and its live deployment
  (owner only). Needs `--yes` when non-interactive — ALWAYS ask the user before deleting.
- `ghostbuild branch list [-R PROJECT] [--json]` lists branches; `ghostbuild branch delete BRANCH [-R PROJECT]` deletes a
  non-`main` branch.
- `ghostbuild repo rewrite-main BRANCH` replaces `main`'s history with a branch's (owner only; normal pushes to
  `main` never rewrite history). Needs `--accept-history-rewrite` when non-interactive — ask the user first.

## Public projects and remixes

- `ghostbuild repo list --public [--json]` lists public projects. `ghostbuild repo view` and `ghostbuild repo clone` work
  read-only on any public project.
- `ghostbuild repo fork OWNER/NAME [--name NAME] [--account ACCOUNT] [--clone]` remixes a project with its history into
  your own space (`--clone` clones it locally with `upstream` pointing to the original). Make changes on the remix.

## After a push

1. `ghostbuild run watch` waits for the shipping run of what you pushed and exits 0 on success (`Live at <url>` for
   `main`, `Preview at <url>` for other branches) or 1 on failure. For code-only repos, it exits 0 immediately
   confirming the code was saved.
2. On failure, `ghostbuild run view --log` prints the build log. Fix the issue, commit, push, and watch again.
3. `ghostbuild run list [--json]` lists recent shipping runs; `ghostbuild run rerun` retries a transient failure.
4. `ghostbuild logs [--since 1h] [--errors] [--limit 50] [--json]` reads recent live runtime logs.
5. `ghostbuild browse` opens the live site, branch preview, or project page.

Run these inside a clone, or pass `-R OWNER/NAME` / `--project OWNER/NAME` from anywhere.

## Secrets, domains, comments, and sharing

- **Secrets** (owner only; stored directly in isolated app runtime secrets, never in GhostBuild's database):
  - `ghostbuild secret list [--json]`
  - `ghostbuild secret set NAME [VALUE]` (reads stdin or prompts if `VALUE` is omitted)
  - `ghostbuild secret delete NAME`
- **Custom domains**:
  - `ghostbuild domain list [--json]`
  - `ghostbuild domain add app.example.com`
  - `ghostbuild domain remove app.example.com`
- **Comments** (works on every project, code-only or live, public or private):
  - `ghostbuild thread list [--json]` / `ghostbuild thread view NUMBER [--json]`
  - `ghostbuild thread create "Title and details"` / `ghostbuild thread reply NUMBER "Reply"`
  - `ghostbuild thread close NUMBER [--reason done|not_planned|duplicate]` / `ghostbuild thread reopen NUMBER`
- **Sharing** (owner only):
  - `ghostbuild share list [--json]`
  - `ghostbuild share add USERNAME_OR_EMAIL [--role edit|view]`
  - `ghostbuild share remove USERNAME_OR_EMAIL`

## Security

- API keys and other secrets belong in GhostBuild secrets (`ghostbuild secret set`), never in files in the project.
- `.env` and `.dev.vars` files are refused on push; keep them in `.gitignore`.
- Never print, log, commit, or paste the GhostBuild token (`ghostbuild auth token`, `~/.config/ghostbuild/token`, or
  `GHOSTBUILD_TOKEN`). Git authenticates through `ghostbuild` automatically.
