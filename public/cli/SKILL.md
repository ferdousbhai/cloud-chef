---
name: cloudchef
description: Work on CloudChef (cloudchef.build) projects from Antigravity or any other AI coding agent via the `cloudchef` CLI — build personalized projects, store code (any language), and ship live to the owner's own Cloudflare account (`cloudflare.config.ts` + `cf`), list, open, create, remix, delete, manage branches, secrets, custom domains, runtime logs, comment threads, and sharing. Use when the user mentions CloudChef or cloudchef.build, wants to build a personalized project or save/ship code on their Cloudflare account, or when the current folder has a git remote on a CloudChef host.
---

# CloudChef

CloudChef is a home for building personalized projects, storing code, and shipping software in the owner's own
Cloudflare account. Each project is stored as a git repository in Cloudflare Artifacts and automatically builds and
ships whenever `cloudflare.config.ts` is present. Any language or code-only project works out of the box without a
Cloudflare config. Run `cloudchef help` for every command, and pass `--json` on list/view commands when you want
machine-readable JSON.

## How to talk to the user

- Use plain, everyday words instead of git or GitHub jargon unless the user asks for technical details:
  - Say **project** (not repository/repo), **remix** (not fork), **ship / put live** (not deploy), **comments** (not issues).
- Handle git commands, branches, and `cloudchef` CLI calls yourself; report outcomes clearly (e.g., saved link, live URL, or preview URL).

## Setup (handle automatically)

- If `cloudchef` is not installed yet, run `curl -fsSL https://cloudchef.build/install.sh | bash` and put `$HOME/.local/bin` on `PATH` for this session (this also installs the skill for Antigravity, Claude Code, Codex, OpenCode, and other harnesses).
- If not signed in (`cloudchef auth status` fails), run `cloudchef auth login` and tell the user in one short sentence to click **Approve connection** in the browser tab that just opened.
- Collaborators working on a project shared with them do **not** need a Cloudflare account of their own—edits, branches, and ships run in the project owner's Cloudflare account automatically. If a collaborator wants to create a brand-new project of their own (or remix one into their own account), send them to `https://cloudchef.build/sign-in` to click **Connect Cloudflare** once—their shared projects keep working as they are—then retry (if the first command returns HTTP 503 while their runtime is preparing, wait ~10 seconds and retry automatically).

## Storing code projects (and shipping live to Cloudflare)

- A project is named `owner/name`, like `ferdous/alberta-plan-glossary`, its web page is
  `https://cloudchef.build/owner/name`, and its git address is `https://cloudchef.build/owner/name.git`.
- **Code-only projects**: any folder or codebase (Python, Go, Rust, docs, scripts, libraries) can be stored on CloudChef
  with zero Cloudflare config. Pushing code stores it cleanly without starting a build.
- **Shipping live to Cloudflare**: whenever the user wants a project live on the web, add `cloudflare.config.ts` and a
  `package.json` `build` script (`cf build` or `vite build` with `@cloudflare/vite-plugin`) at the root:
  - Pushing to `main` ships the project live in the owner's Cloudflare account (`cf deploy --prebuilt --provision=true`
    on owner/admin pushes automatically provisions missing D1, KV, R2, Queue, and Workflow resources and applies
    `migrations/*.sql`).
  - Pushing any other branch ships a preview URL and leaves the live site untouched.
- `cloudchef repo list [--json]` lists projects you can use (`--public` lists everyone's public projects).
- `cloudchef repo view [OWNER/NAME] [--json]` inspects one project.
- `cloudchef repo clone OWNER/NAME [DIR]` clones into `~/Code/OWNER/NAME` by default (change with `cloudchef config set clone-dir PATH`).
- `cloudchef repo create NAME --push` inside a git repo creates a new CloudChef project with its full history, adds the
  `cloudchef` remote, and pushes to `main`. Without `--push` it creates an empty project. On a folder without git
  commits, it uploads the files as the first save. Flags: `--remote NAME`, `--account ACCOUNT`, `--source DIR`.
- `cloudchef repo edit OWNER/NAME --visibility public|private` changes visibility. Making a project public requires
  `--accept-visibility-change-consequences` when non-interactive — ask the user first, since anyone on the web can then
  read and remix the code.
- `cloudchef repo rename NEW-NAME [-R OWNER/NAME]` renames the project and updates local git remotes (old links keep
  redirecting). Needs `--yes` when non-interactive — ask the user first.
- `cloudchef repo delete [OWNER/NAME] [--yes]` permanently deletes the project, its code, and exclusive Cloudflare
  resources (owner/admin only). Needs `--yes` when non-interactive — ALWAYS ask the user before deleting.
- `cloudchef branch list [-R PROJECT] [--json]` lists branches; `cloudchef branch delete BRANCH [-R PROJECT]` deletes a
  non-`main` branch.
- `cloudchef repo rewrite-main BRANCH` replaces `main`'s history with a branch's (owner/admin only; normal pushes to
  `main` never rewrite history). Needs `--accept-history-rewrite` when non-interactive — ask the user first.

## Public projects and remixes

- `cloudchef repo list --public [--json]` lists public projects. `cloudchef repo view` and `cloudchef repo clone` work
  read-only on any public project.
- `cloudchef repo fork OWNER/NAME [--name NAME] [--account ACCOUNT] [--clone]` remixes a project with its history into
  your own account (`--clone` clones it locally with `upstream` pointing to the original). Make changes on the remix.

## After a push

1. `cloudchef run watch` waits for the shipping run of what you pushed and exits 0 on success (`Live at <url>` for
   `main`, `Preview at <url>` for other branches) or 1 on failure. If the project has no `cloudflare.config.ts`, it
   exits 0 immediately confirming the code was saved.
2. On failure, `cloudchef run view --log` prints the build log. Fix the issue, commit, push, and watch again.
3. `cloudchef run list [--json]` lists recent shipping runs; `cloudchef run rerun` retries a transient failure.
4. `cloudchef logs [--since 1h] [--errors] [--limit 50] [--json]` reads recent Cloudflare Worker runtime logs.
5. `cloudchef browse` opens the live site, branch preview, or project page.

Run these inside a clone, or pass `-R OWNER/NAME` / `--project OWNER/NAME` from anywhere.

## Secrets, domains, comments, and sharing

- **Secrets** (owner/admin only; stored directly on the Cloudflare Worker, never in CloudChef):
  - `cloudchef secret list [--json]`
  - `cloudchef secret set NAME [VALUE]` (reads stdin or prompts if `VALUE` is omitted)
  - `cloudchef secret delete NAME`
- **Custom domains** (owner/admin only; any hostname inside an active zone in the Cloudflare account):
  - `cloudchef domain list [--json]`
  - `cloudchef domain add app.example.com`
  - `cloudchef domain remove app.example.com`
- **Comments** (works on every project, code-only or shipped, public or private):
  - `cloudchef thread list [--json]` / `cloudchef thread view NUMBER [--json]`
  - `cloudchef thread create "Title and details"` / `cloudchef thread reply NUMBER "Reply"`
  - `cloudchef thread close NUMBER [--reason done|not_planned|duplicate]` / `cloudchef thread reopen NUMBER`
- **Sharing** (owner/admin only):
  - `cloudchef share list [--json]`
  - `cloudchef share add USERNAME_OR_EMAIL [--role edit|view]`
  - `cloudchef share remove USERNAME_OR_EMAIL`

## Security

- API keys and other secrets belong in Cloudflare (`cloudchef secret set`), never in files in the project.
- `.env` and `.dev.vars` files are refused on push; keep them in `.gitignore`.
- Never print, log, commit, or paste the CloudChef token (`cloudchef auth token`, `~/.config/cloudchef/token`, or
  `CLOUDCHEF_TOKEN`). Git authenticates through `cloudchef` automatically.
