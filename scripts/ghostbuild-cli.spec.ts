import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { env as hostEnvironment } from 'node:process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractZip } from '../app/lib/.server/cloudflare/zip-extract';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(rootDir, 'public/cli/ghostbuild');
const INSTALLER = join(rootDir, 'public/install.sh');
const TOKEN = 'cct_test_token_123';

/** The projects TSV: name, account, role, last publish, site, id, full name, visibility. */
const PROJECTS = [
  [
    'alpha',
    "Sara's sites",
    'edit',
    'succeeded',
    'https://alpha.example.com',
    'proj-alpha-sara',
    'sara/alpha',
    'public',
  ],
  ['alpha', 'Personal', 'view', '-', '-', 'proj-alpha-personal', 'ferdous/alpha', 'private'],
  // An account called "sara" whose "alpha" has no full name yet: `sara/alpha` still means sara's project above.
  ['alpha', 'sara', 'edit', '-', '-', 'proj-alpha-legacy', '-', 'private'],
  ['Alberta plan glossary', 'Personal', 'edit', 'failed', '-', 'proj-beta', 'ferdous/alberta-plan-glossary', 'private'],
  ['watched', 'Personal', 'edit', 'building', '-', 'proj-watched', 'ferdous/watched', 'private'],
  ['broken', 'Personal', 'edit', 'failed', '-', 'proj-broken', 'ferdous/broken', 'private'],
  ['Old site', "Sara's sites", 'edit', '-', '-', 'proj-old', '-', 'private'],
];
/** The Explore TSV (everyone's public projects): full name, name, owner's name, site, id. */
const EXPLORE = [
  ['sara/alpha', 'alpha', 'Sara', 'https://alpha.example.com', 'proj-alpha-sara'],
  ['maria/recipes', 'Recipes', 'Maria', 'https://recipes.example.com', 'proj-recipes'],
  ['-', 'Untitled', 'Omar', '-', 'proj-untitled'],
];
/** Where each clonable project's git is served: by its full name, else by its id. `sara/recipes` is the copy that
 * `repo fork maria/recipes` makes. */
const SERVED = [
  'sara/alpha.git',
  'ferdous/alberta-plan-glossary.git',
  'git/proj-old.git',
  'maria/recipes.git',
  'sara/recipes.git',
  'ferdous/broken.git',
];

/** A JSON value, as the fake answers. */
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** The CLI's JSON request bodies hold only strings. */
const RequestBody = z.record(z.string(), z.string());

/** One field of a JSON request body, or '' when it has none. */
function bodyField(body: Buffer, key: string): string {
  return RequestBody.parse(JSON.parse(body.toString()))[key] ?? '';
}

type Upload = { query: URLSearchParams; contentType: string | undefined; body: Buffer };

/** A GhostBuild that answers the command-line API, plus dumb-HTTP git repositories at /<owner>/<name>.git and
 * /git/<id>.git. */
class FakeGhostBuild {
  server: Server;
  host = '';
  polls = 0;
  watchPolls = 0;
  uploads: Upload[] = [];
  reruns: string[] = [];
  visibilityChanges: string[] = [];
  renames: string[] = [];
  deletes: string[] = [];
  deletedBranches: string[] = [];
  copies: Record<string, string>[] = [];
  rewrites: Record<string, string>[] = [];
  /** What a rewrite of main answers instead of moving it, when set. */
  rewriteRefusal: { status: number; error: string } | null = null;
  hasCloudflare = true;
  hasSharedProjects = false;
  gitRoot: string;

  constructor(gitRoot: string) {
    this.gitRoot = gitRoot;
    this.server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => this.handle(request, response, Buffer.concat(chunks)));
    });
  }

  async start() {
    await new Promise<void>((resolveListen) => this.server.listen(0, '127.0.0.1', resolveListen));
    const { port } = z.object({ port: z.number() }).parse(this.server.address());
    this.host = `http://127.0.0.1:${port}`;
  }

  stop() {
    return new Promise<void>((resolveClose) => this.server.close(() => resolveClose()));
  }

  handle(request: IncomingMessage, response: ServerResponse, body: Buffer) {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const json = (status: number, value: Json) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    const text = (status: number, value: string) => {
      response.writeHead(status, { 'Content-Type': 'text/plain' });
      response.end(value);
    };
    const route = `${request.method} ${url.pathname}`;

    if (route === 'GET /cli/ghostbuild') {
      return text(200, readFileSync(SCRIPT, 'utf8'));
    }
    if (/^\/[^/]+\/[^/]+\.git\//.test(url.pathname)) {
      const basic = `Basic ${Buffer.from(`ghostbuild:${TOKEN}`).toString('base64')}`;
      if (request.headers.authorization !== basic) {
        response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="GhostBuild"' });
        return response.end('Use a command-line token.\n');
      }
      // Pushes need smart HTTP, which git's own http-backend answers; clones read the files as dumb HTTP.
      if (url.searchParams.get('service') === 'git-receive-pack' || url.pathname.endsWith('/git-receive-pack')) {
        return this.smartGit(request, response, url, body);
      }
      const file = join(this.gitRoot, url.pathname);
      if (!file.startsWith(this.gitRoot) || !existsSync(file) || statSync(file).isDirectory()) {
        return text(404, 'Not found.\n');
      }
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      return response.end(readFileSync(file));
    }
    if (route === 'POST /api/command-line/login') {
      const label = bodyField(body, 'label');
      if (!label.endsWith('(ghostbuild CLI)')) {
        return json(400, { error: 'Bad label.' });
      }
      return json(200, {
        deviceCode: 'device-1',
        userCode: 'WXYZ-1234',
        verificationUri: `${this.host}/device`,
        verificationUriComplete: `${this.host}/device?code=WXYZ-1234`,
        interval: 0,
        expiresIn: 600,
      });
    }
    if (route === 'POST /api/command-line/login/poll') {
      const deviceCode = bodyField(body, 'deviceCode');
      if (deviceCode !== 'device-1') {
        return json(400, { error: 'Unknown sign-in.' });
      }
      this.polls += 1;
      if (this.polls < 2) {
        return json(428, { error: 'pending' });
      }
      return json(200, {
        token: TOKEN,
        user: { email: 'sara@example.com' },
        hasCloudflare: this.hasCloudflare,
        hasSharedProjects: this.hasSharedProjects,
      });
    }

    if (request.headers.authorization !== `Bearer ${TOKEN}`) {
      return json(401, { error: 'Use a command-line token from GhostBuild Settings.' });
    }
    if (route === 'GET /api/command-line/user') {
      return json(200, {
        id: 'u1',
        name: 'Sara',
        email: 'sara@example.com',
        hasCloudflare: this.hasCloudflare,
        hasSharedProjects: this.hasSharedProjects,
      });
    }
    if (route === 'GET /api/command-line/projects') {
      if (url.searchParams.get('format') === 'tsv') {
        return text(200, PROJECTS.map((row) => row.join('\t')).join('\n') + '\n');
      }
      return json(200, {
        projects: PROJECTS.map(([name, account, , , , id, fullName, visibility]) => ({
          id,
          name,
          account,
          fullName: fullName === '-' ? null : fullName,
          visibility,
        })),
      });
    }
    if (route === 'GET /api/explore') {
      if (url.searchParams.get('format') === 'tsv') {
        return text(200, EXPLORE.map((row) => row.join('\t')).join('\n') + '\n');
      }
      return json(200, {
        projects: EXPLORE.map(([fullName, name, ownerName, siteUrl, id]) => ({
          id,
          name,
          fullName: fullName === '-' ? null : fullName,
          owner: { username: fullName === '-' ? null : fullName.split('/')[0], name: ownerName },
          siteUrl: siteUrl === '-' ? null : siteUrl,
        })),
      });
    }
    if (route === 'POST /api/command-line/projects/visibility') {
      const project = bodyField(body, 'project');
      const visibility = bodyField(body, 'visibility');
      if (project === 'proj-alpha-personal') {
        return json(403, { error: "Only someone who can edit this project's settings can change who sees it." });
      }
      this.visibilityChanges.push(`${project}:${visibility}`);
      return json(200, { visibility });
    }
    if (route === 'POST /api/command-line/projects/rename') {
      const name = bodyField(body, 'name');
      if (name === 'taken') {
        return json(409, { error: 'You already have a project called taken.' });
      }
      this.renames.push(`${bodyField(body, 'project')}:${name}`);
      return json(200, { fullName: `ferdous/${name}` });
    }
    if (route === 'POST /api/command-line/projects/delete') {
      this.deletes.push(bodyField(body, 'project'));
      return json(200, { ok: true });
    }
    if (route === 'GET /api/command-line/branches') {
      return url.searchParams.get('format') === 'tsv'
        ? text(200, 'branch\tcommit\tdefault\nmain\tabcdef1234567890\tdefault\nfeature\t1234567aaaaaaaa\t-\n')
        : json(200, {
            defaultBranch: 'main',
            branches: [
              { name: 'main', sha: 'abcdef1234567890', isDefault: true },
              { name: 'feature', sha: '1234567aaaaaaaa', isDefault: false },
            ],
          });
    }
    if (route === 'POST /api/command-line/branches/delete') {
      const project = bodyField(body, 'project');
      const branch = bodyField(body, 'branch');
      if (branch === 'main') {
        return json(400, { error: 'Cannot delete the main branch.' });
      }
      this.deletedBranches.push(`${project}:${branch}`);
      return json(200, { ok: true, deleted: branch });
    }
    if (route === 'GET /api/command-line/projects/moved') {
      return url.searchParams.get('project') === 'ferdous/old-glossary'
        ? json(200, { fullName: 'ferdous/alberta-plan-glossary' })
        : json(404, { error: 'No such project.' });
    }
    if (route === 'POST /api/command-line/projects/copy') {
      const copy = RequestBody.parse(JSON.parse(body.toString()));
      this.copies.push(copy);
      const name = copy.name ?? 'Recipes';
      const fullName = `sara/${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      return json(201, { project: { id: 'proj-copy', name, fullName, gitUrl: `${this.host}/${fullName}.git` } });
    }
    if (route === 'POST /api/command-line/projects/rewrite-main') {
      const rewrite = RequestBody.parse(JSON.parse(body.toString()));
      this.rewrites.push(rewrite);
      if (rewrite.project === 'proj-alpha-sara') {
        return json(403, { error: 'Only the project’s owner, or one of its team’s admins, can rewrite its main.' });
      }
      if (this.rewriteRefusal) {
        return json(this.rewriteRefusal.status, { error: this.rewriteRefusal.error });
      }
      // ferdous/broken's repository: main moves from the commit the command read, as GhostBuild's does.
      const served = join(this.gitRoot, 'ferdous/broken.git');
      // A branch that only adds to main is no rewrite, as GhostBuild says.
      let rewritten = true;
      try {
        execFileSync('git', ['merge-base', '--is-ancestor', rewrite.expected ?? '', rewrite.commit ?? ''], {
          cwd: served,
        });
        rewritten = false;
      } catch {
        // Not an ancestor: a rewrite.
      }
      execFileSync('git', ['update-ref', 'refs/heads/main', rewrite.commit ?? '', rewrite.expected ?? ''], {
        cwd: served,
      });
      execFileSync('git', ['update-server-info'], { cwd: served });
      return json(200, {
        oldCommit: rewrite.expected ?? '',
        newCommit: rewrite.commit ?? '',
        rewritten,
        recorded: true,
      });
    }
    if (route === 'GET /api/command-line/runs') {
      const project = url.searchParams.get('project');
      // Each row's last value is its address, sent only when asked for `with=url`.
      let rows: string[][] = [];
      let answersUrl = url.searchParams.get('with') === 'url';
      if (project === 'proj-beta') {
        rows = [
          ['failed', 'production', 'main', 'abcdef1234567890', '2026-10-27T10:00:00Z', 'run-2', '-'],
          [
            'succeeded',
            'preview',
            'feature',
            '1234567aaaaaaaa',
            '2026-10-26T10:00:00Z',
            'run-1',
            'https://feature-glossary.ferdous.workers.dev',
          ],
        ];
      } else if (project === 'proj-watched') {
        this.watchPolls += 1;
        const state = ['queued', 'building', 'building', 'succeeded'][Math.min(this.watchPolls - 1, 3)];
        const address = state === 'succeeded' ? 'https://watched.ferdous.workers.dev' : '-';
        rows = [[state, 'production', 'main', 'feedface00000000', '2026-10-27T11:00:00Z', 'run-w', address]];
      } else if (project === 'proj-broken') {
        // A server from before the address: no url column, whatever the command line asks.
        answersUrl = false;
        rows = [['failed', 'production', 'main', 'deadbeef0000000', '2026-10-27T12:00:00Z', 'run-b', '-']];
      } else {
        return json(404, { error: 'Not found.' });
      }
      const columns = answersUrl ? 7 : 6;
      return text(200, rows.map((row) => row.slice(0, columns).join('\t')).join('\n') + '\n');
    }
    if (route === 'GET /api/command-line/log') {
      if (url.searchParams.get('project') !== 'proj-beta' || url.searchParams.get('deployment') !== 'run-2') {
        return json(404, { error: 'Not found.' });
      }
      return text(200, 'npm run build\nError: Cannot find module "./missing"\n');
    }
    if (route === 'POST /api/command-line/runs/rerun') {
      this.reruns.push(`${bodyField(body, 'project')}:${bodyField(body, 'deployment')}`);
      return json(200, { deployment: { id: 'run-3' } });
    }
    if (route === 'POST /api/command-line/projects/create') {
      this.uploads.push({ query: url.searchParams, contentType: request.headers['content-type'], body });
      // A person with a username gets an OWNER/NAME; "plain" stands for one made before usernames.
      const name = url.searchParams.get('name') ?? '';
      const fullName = name === 'plain' ? null : `sara/${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      if (url.searchParams.get('empty') === '1' && fullName) {
        // An empty project: a repository with no commits, waiting for its first push.
        execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(this.gitRoot, `${fullName}.git`)]);
      }
      return json(201, {
        project: {
          id: 'proj-new',
          name,
          fullName,
          gitUrl: fullName ? `${this.host}/${fullName}.git` : `${this.host}/git/proj-new.git`,
        },
      });
    }
    if (route === 'GET /api/command-line/secrets') {
      return url.searchParams.get('format') === 'tsv'
        ? text(200, 'name\ttype\nAPI_KEY\tsecret_text\n')
        : json(200, { workerName: 'beta', secrets: [{ name: 'API_KEY', type: 'secret_text' }] });
    }
    if (route === 'POST /api/command-line/secrets/set') {
      return json(200, { ok: true, name: bodyField(body, 'name') });
    }
    if (route === 'POST /api/command-line/secrets/delete') {
      return json(200, { ok: true, name: bodyField(body, 'name') });
    }
    if (route === 'GET /api/command-line/domains') {
      return url.searchParams.get('format') === 'tsv'
        ? text(200, 'hostname\tzone\tid\napp.example.com\texample.com\tdom-1\n')
        : json(200, { workerName: 'beta', domains: [{ id: 'dom-1', hostname: 'app.example.com' }], zones: [] });
    }
    if (route === 'POST /api/command-line/domains/add') {
      return json(200, { domain: { id: 'dom-2', hostname: bodyField(body, 'hostname') } });
    }
    if (route === 'POST /api/command-line/domains/delete') {
      return json(200, { ok: true, hostname: bodyField(body, 'hostname') });
    }
    if (route === 'GET /api/command-line/logs') {
      return url.searchParams.get('format') === 'tsv'
        ? text(200, 'time\tlevel\toutcome\tstatus\tmessage\n2026-12-11T00:00:00Z\terror\texception\t500\tBoom\n')
        : json(200, { workerName: 'beta', logs: [{ level: 'error', message: 'Boom' }] });
    }
    if (route === 'GET /api/command-line/threads') {
      return url.searchParams.get('number')
        ? text(200, 'kind\tauthor\tcreated_at\tstate\tbody\nthread\tsara\t2026-12-11T00:00:00Z\topen\tBug report\n')
        : text(200, 'number\tstate\tauthor\treplies\tbody\n#1\topen\tsara\t0\tBug report\n');
    }
    if (route === 'POST /api/command-line/threads/create') {
      return json(201, { thread: { id: 't-1', number: 2 } });
    }
    if (route === 'POST /api/command-line/threads/reply') {
      return json(201, { comment: { id: 'c-1' } });
    }
    if (route === 'POST /api/command-line/threads/state') {
      return json(200, { thread: { id: 't-1', number: 1, state: 'closed' } });
    }
    if (route === 'GET /api/command-line/shares') {
      return text(200, 'kind\twho\trole\tname\nmember\tben\tedit\tBen\n');
    }
    if (route === 'POST /api/command-line/shares/add') {
      return json(200, { shared: 'Ben', role: 'edit' });
    }
    if (route === 'POST /api/command-line/shares/remove') {
      return json(200, { removed: 'ben', kind: 'member' });
    }
    return json(404, { error: `No route ${route}.` });
  }

  /** Answers a smart-HTTP git request through `git http-backend` (CGI), as the signed-in "ghostbuild". */
  smartGit(request: IncomingMessage, response: ServerResponse, url: URL, body: Buffer) {
    const backend = spawn('git', ['http-backend'], {
      env: {
        PATH: hostEnvironment.PATH ?? '/usr/bin:/bin',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_PROJECT_ROOT: this.gitRoot,
        GIT_HTTP_EXPORT_ALL: '1',
        REMOTE_USER: 'ghostbuild',
        REQUEST_METHOD: request.method ?? 'GET',
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: request.headers['content-type'] ?? '',
        CONTENT_LENGTH: String(body.length),
        HTTP_CONTENT_ENCODING: request.headers['content-encoding'] ?? '',
        GIT_PROTOCOL: String(request.headers['git-protocol'] ?? ''),
      },
    });
    const chunks: Buffer[] = [];
    backend.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    backend.on('close', () => {
      const output = Buffer.concat(chunks);
      const split = output.indexOf('\r\n\r\n');
      const headers: Record<string, string> = {};
      let status = 200;
      for (const line of output.subarray(0, split).toString().split('\r\n')) {
        const [key, value] = [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()];
        if (key.toLowerCase() === 'status') {
          status = Number.parseInt(value, 10);
        } else {
          headers[key] = value;
        }
      }
      response.writeHead(status, headers);
      response.end(output.subarray(split + 4));
    });
    // git may answer and exit before reading all of a request it refuses; what it didn't read doesn't matter.
    backend.stdin.on('error', () => undefined);
    backend.stdin.end(body);
  }
}

type Result = { code: number | null; stdout: string; stderr: string };

let fake: FakeGhostBuild;
let workDir: string;

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    env: { PATH: hostEnvironment.PATH ?? '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
}

/** A fresh HOME, optionally already logged in. */
function makeHome(loggedIn = true) {
  const home = mkdtempSync(join(workDir, 'home-'));
  if (loggedIn) {
    mkdirSync(join(home, '.config/ghostbuild'), { recursive: true });
    writeFileSync(join(home, '.config/ghostbuild/token'), `${TOKEN}\n`, { mode: 0o600 });
  }
  return home;
}

/** Only what the script needs from this machine (its PATH), so no GHOSTBUILD_, GIT_ or XDG_ setting leaks in. */
function environment(home: string, extra: Record<string, string> = {}) {
  return {
    PATH: hostEnvironment.PATH ?? '/usr/bin:/bin',
    TMPDIR: tmpdir(),
    HOME: home,
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GHOSTBUILD_HOST: fake.host,
    GHOSTBUILD_BROWSER: 'true',
    ...extra,
  };
}

function cli(
  home: string,
  args: string[],
  options: { cwd?: string; input?: string; env?: Record<string, string> } = {},
): Promise<Result> {
  return runBash([SCRIPT, ...args], home, options);
}

function runBash(
  args: string[],
  home: string,
  options: { cwd?: string; input?: string; env?: Record<string, string> } = {},
): Promise<Result> {
  return new Promise((resolveRun) => {
    const child = spawn('bash', args, { cwd: options.cwd ?? home, env: environment(home, options.env) });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('close', (code) => resolveRun({ code, stdout, stderr }));
    // The command may exit before reading input it doesn't need.
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input ?? '');
  });
}

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'ghostbuild-cli-'));
  // The project every clone test fetches, served the way dumb-HTTP git reads it.
  const source = join(workDir, 'source');
  mkdirSync(source);
  git(source, 'init', '-q', '-b', 'main');
  writeFileSync(join(source, 'index.html'), '<h1>alpha</h1>\n');
  git(source, 'add', '-A');
  git(source, 'commit', '-q', '-m', 'First');
  const gitRoot = join(workDir, 'served');
  mkdirSync(gitRoot);
  for (const path of SERVED) {
    git(workDir, 'clone', '-q', '--bare', source, join(gitRoot, path));
    git(join(gitRoot, path), 'update-server-info');
  }
  fake = new FakeGhostBuild(gitRoot);
  await fake.start();
});

afterAll(async () => {
  await fake?.stop();
  rmSync(workDir, { recursive: true, force: true });
});

describe('ghostbuild auth', () => {
  it('logs in with the device flow, saves the token privately and sets up git', async () => {
    const home = makeHome(false);
    const result = await cli(home, ['auth', 'login']);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('WXYZ-1234');
    expect(result.stdout).toContain(`Open ${fake.host}/device?code=WXYZ-1234`);
    expect(result.stdout).toContain('Logged in as sara@example.com');
    expect(fake.polls).toBe(2);

    const tokenFile = join(home, '.config/ghostbuild/token');
    expect(readFileSync(tokenFile, 'utf8').trim()).toBe(TOKEN);
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);

    const helpers = execFileSync('git', ['config', '--global', '--get-all', `credential.${fake.host}.helper`], {
      env: environment(home),
      encoding: 'utf8',
    }).split('\n');
    expect(helpers[0]).toBe('');
    expect(helpers[1]).toMatch(/^!'.*\/public\/cli\/ghostbuild' auth git-credential$/);
    expect(
      execFileSync('git', ['config', '--global', `credential.${fake.host}.username`], {
        env: environment(home),
        encoding: 'utf8',
      }).trim(),
    ).toBe('ghostbuild');

    // Running auth setup-git a second time stays idempotent even with multiple helper entries.
    expect((await cli(home, ['auth', 'setup-git'])).code).toBe(0);

    // git itself now gets the token from the helper.
    const port = new URL(fake.host).port;
    const filled = spawnSync('git', ['credential', 'fill'], {
      env: environment(home),
      input: `protocol=http\nhost=127.0.0.1:${port}\n\n`,
      encoding: 'utf8',
    });
    expect(filled.stdout).toContain(`password=${TOKEN}`);

    const status = await cli(home, ['auth', 'status']);
    expect(status.stdout).toContain(`Logged in to 127.0.0.1:${port} as sara@example.com`);
    expect(status.stdout).not.toContain('not connected');

    // Device login prints the user's email cleanly without Cloudflare connection nags.
    fake.hasCloudflare = false;
    fake.hasSharedProjects = false;
    try {
      const login = await cli(makeHome(false), ['auth', 'login']);
      expect(login.code).toBe(0);
      expect(login.stdout).toContain('Logged in as sara@example.com');
      expect(login.stdout).not.toContain('Cloudflare');

      const nextStatus = await cli(home, ['auth', 'status']);
      expect(nextStatus.code).toBe(0);
      expect(nextStatus.stdout).toContain(`Logged in to 127.0.0.1:${port} as sara@example.com`);
      expect(nextStatus.stdout).not.toContain('Cloudflare');
    } finally {
      fake.hasCloudflare = true;
      fake.hasSharedProjects = false;
    }
  });

  it('answers git only for the GhostBuild host', async () => {
    const home = makeHome();
    const port = new URL(fake.host).port;
    const ours = await cli(home, ['auth', 'git-credential', 'get'], {
      input: `protocol=http\nhost=127.0.0.1:${port}\npath=git/proj-beta.git\n\n`,
    });
    expect(ours.stdout).toContain('username=ghostbuild\n');
    expect(ours.stdout).toContain(`password=${TOKEN}\n`);

    for (const input of ['protocol=https\nhost=github.com\n\n', `protocol=https\nhost=127.0.0.1:${port}\n\n`]) {
      const other = await cli(home, ['auth', 'git-credential', 'get'], { input });
      expect(other).toMatchObject({ code: 0, stdout: '' });
    }
    const stored = await cli(home, ['auth', 'git-credential', 'store'], { input: 'protocol=http\n\n' });
    expect(stored).toMatchObject({ code: 0, stdout: '' });
  });

  it('tells a person without a valid token to log in', async () => {
    const home = makeHome(false);
    const list = await cli(home, ['repo', 'list']);
    expect(list.code).toBe(1);
    expect(list.stderr).toContain('ghostbuild auth login');

    const revoked = await cli(home, ['repo', 'list'], { env: { GHOSTBUILD_TOKEN: 'cct_revoked' } });
    expect(revoked.code).toBe(1);
    expect(revoked.stderr).toContain('Use a command-line token from GhostBuild Settings. Run: ghostbuild auth login');

    const status = await cli(home, ['auth', 'status'], { env: { GHOSTBUILD_TOKEN: 'cct_revoked' } });
    expect(status.code).toBe(1);
    expect(status.stdout).toContain('Not logged in');
  });

  it('logs out by deleting the token file', async () => {
    const home = makeHome();
    const result = await cli(home, ['auth', 'logout']);
    expect(result.stdout).toContain('Settings → Command line');
    expect(existsSync(join(home, '.config/ghostbuild/token'))).toBe(false);
  });
});

describe('ghostbuild repo', { timeout: 30_000 }, () => {
  it('lists projects as a table', async () => {
    const result = await cli(makeHome(), ['repo', 'list']);
    expect(result.code).toBe(0);
    const lines = result.stdout.trimEnd().split('\n');
    expect(lines[0]).toMatch(/^NAME\s+ACCOUNT\s+ROLE\s+VISIBILITY\s+PUBLISH\s+SITE$/);
    expect(lines).toHaveLength(PROJECTS.length + 1);
    expect(lines[1]).toMatch(
      /^sara\/alpha\s+Sara's sites\s+edit\s+public\s+succeeded\s+https:\/\/alpha\.example\.com$/,
    );
    expect(lines[4]).toMatch(/^ferdous\/alberta-plan-glossary\s+Personal\s+edit\s+private\s+failed\s+-$/);
    // A project without a full name yet shows its name.
    expect(lines[7]).toMatch(/^Old site\s+Sara's sites\s+edit\s+private\s+-\s+-$/);
    expect(result.stdout).not.toContain('proj-');
    // Columns line up.
    expect(lines[1].indexOf('edit')).toBe(lines[0].indexOf('ROLE'));
    expect(lines[1].indexOf('public')).toBe(lines[0].indexOf('VISIBILITY'));
  });

  it("lists everyone's public projects with --public", async () => {
    const home = makeHome();
    const result = await cli(home, ['repo', 'list', '--public']);
    expect(result.code).toBe(0);
    const lines = result.stdout.trimEnd().split('\n');
    expect(lines[0]).toMatch(/^NAME\s+OWNER\s+SITE$/);
    expect(lines).toHaveLength(EXPLORE.length + 1);
    expect(lines[2]).toMatch(/^maria\/recipes\s+Maria\s+https:\/\/recipes\.example\.com$/);
    // One without a full name yet shows its name.
    expect(lines[3]).toMatch(/^Untitled\s+Omar\s+-$/);
    expect(result.stdout).not.toContain('proj-');

    const asJson = await cli(home, ['repo', 'list', '--public', '--json']);
    const parsed = z.object({ projects: z.array(z.object({ id: z.string() })) }).parse(JSON.parse(asJson.stdout));
    expect(parsed.projects.map((project) => project.id)).toEqual(EXPLORE.map((row) => row[4]));
  });

  it('finds a public project that is not one of yours by OWNER/NAME, and clones it', async () => {
    const home = makeHome();
    const view = await cli(home, ['repo', 'view', 'Maria/Recipes', '--json']);
    expect(view.code).toBe(0);
    expect(JSON.parse(view.stdout)).toEqual({
      id: 'proj-recipes',
      name: 'Recipes',
      fullName: 'maria/recipes',
      account: 'Maria',
      role: null,
      visibility: 'public',
      gitUrl: `${fake.host}/maria/recipes.git`,
      siteUrl: 'https://recipes.example.com',
      lastPublishState: null,
    });
    const shown = await cli(home, ['repo', 'view', 'maria/recipes']);
    expect(shown.stdout).toMatch(/^owner:\s+Maria$/m);
    expect(shown.stdout).toMatch(/^visibility:\s+public$/m);

    // Your own project wins over the public list, and a bare name never matches someone else's project.
    expect((await cli(home, ['repo', 'view', 'sara/alpha'])).stdout).toMatch(/^role:\s+edit$/m);
    expect((await cli(home, ['repo', 'view', 'recipes'])).code).toBe(1);

    expect((await cli(home, ['auth', 'setup-git'])).code).toBe(0);
    const cloned = await cli(home, ['repo', 'clone', 'maria/recipes']);
    const target = join(home, 'Code/maria/recipes');
    expect(cloned.stdout).toContain(`Cloned maria/recipes into ${target}`);
    expect(git(target, 'remote', 'get-url', 'origin').trim()).toBe(`${fake.host}/maria/recipes.git`);
    // Inside its clone, the public project is the default PROJECT.
    expect((await cli(home, ['repo', 'view'], { cwd: target })).stdout).toMatch(/^id:\s+proj-recipes$/m);
  });

  it('renames a project, asking first, and finds it by its old address', async () => {
    const home = makeHome();
    const before = fake.renames.length;
    const unconfirmed = await cli(home, ['repo', 'rename', 'glossary', '-R', 'ferdous/alberta-plan-glossary']);
    expect(unconfirmed.code).toBe(1);
    expect(unconfirmed.stderr).toContain('add --yes');
    expect(fake.renames).toHaveLength(before);

    const renamed = await cli(home, ['repo', 'rename', 'glossary', '-R', 'ferdous/alberta-plan-glossary', '--yes']);
    expect(renamed.code).toBe(0);
    expect(renamed.stdout).toBe('ferdous/alberta-plan-glossary is now ferdous/glossary.\n');
    expect(fake.renames.at(-1)).toBe('proj-beta:glossary');

    const taken = await cli(home, ['repo', 'rename', 'taken', '-R', 'ferdous/alberta-plan-glossary', '-y']);
    expect(taken.code).toBe(1);
    expect(taken.stderr).toContain('You already have a project called taken.');

    const moved = await cli(home, ['repo', 'view', 'ferdous/old-glossary']);
    expect(moved.code).toBe(0);
    expect(moved.stdout).toContain('ferdous/alberta-plan-glossary');
  });

  it("points only the remotes at the old address to the new one, renaming this folder's project", async () => {
    const home = makeHome();
    const folder = mkdtempSync(join(workDir, 'renamed-'));
    git(folder, 'init', '-q');
    git(folder, 'remote', 'add', 'origin', `${fake.host}/ferdous/alberta-plan-glossary.git`);
    git(folder, 'remote', 'add', 'other', 'https://example.com/elsewhere.git');
    const renamed = await cli(home, ['repo', 'rename', 'glossary', '--yes'], { cwd: folder });
    expect(renamed.code).toBe(0);
    expect(renamed.stdout).toContain(`Updated git remote origin: ${fake.host}/ferdous/glossary.git`);
    expect(git(folder, 'remote', 'get-url', 'origin').trim()).toBe(`${fake.host}/ferdous/glossary.git`);
    expect(git(folder, 'remote', 'get-url', 'other').trim()).toBe('https://example.com/elsewhere.git');
  });

  it('changes visibility, asking for consent before making a project public', async () => {
    const home = makeHome();
    const before = fake.visibilityChanges.length;
    const unconsented = await cli(home, ['repo', 'edit', 'ferdous/alberta-plan-glossary', '--visibility', 'public']);
    expect(unconsented.code).toBe(1);
    expect(unconsented.stderr).toContain('Anyone signed in to GhostBuild can find, read and copy a public project.');
    expect(unconsented.stderr).toContain('--accept-visibility-change-consequences');
    expect(fake.visibilityChanges).toHaveLength(before);

    const made = await cli(home, [
      'repo',
      'edit',
      'ferdous/alberta-plan-glossary',
      '--visibility',
      'public',
      '--accept-visibility-change-consequences',
    ]);
    expect(made.code).toBe(0);
    expect(made.stdout).toBe('ferdous/alberta-plan-glossary is now public.\n');
    expect(fake.visibilityChanges.at(-1)).toBe('proj-beta:public');

    // Private needs no consent.
    const hidden = await cli(home, ['repo', 'edit', 'alberta-plan-glossary', '--visibility=private']);
    expect(hidden.stdout).toBe('ferdous/alberta-plan-glossary is now private.\n');
    expect(fake.visibilityChanges.at(-1)).toBe('proj-beta:private');

    const refused = await cli(home, ['repo', 'edit', 'ferdous/alpha', '--visibility', 'private']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("Only someone who can edit this project's settings can change who sees it.");
    expect(refused.stderr).toContain('HTTP 403');

    const bad = await cli(home, ['repo', 'edit', 'ferdous/alpha', '--visibility', 'internal']);
    expect(bad.code).toBe(1);
    expect((await cli(home, ['repo', 'edit', 'ferdous/alpha'])).stderr).toContain('Nothing to change');
  });

  /** Gives the served repository `path` a branch `branch` holding a history of its own (main's, rewritten); its commit. */
  function pushRewrittenBranch(path: string, branch: string) {
    const served = join(workDir, 'served', path);
    const local = mkdtempSync(join(workDir, 'rewrite-'));
    git(local, 'init', '-q', '-b', branch);
    writeFileSync(join(local, 'index.html'), `<h1>alpha</h1>\n<!-- ${branch} -->\n`);
    git(local, 'add', '-A');
    git(local, 'commit', '-q', '-m', 'Without the recordings');
    git(local, 'push', '-q', served, `${branch}:refs/heads/${branch}`);
    git(served, 'update-server-info');
    return git(local, 'rev-parse', 'HEAD').trim();
  }

  it('rewrites main to a branch only once the owner says yes, from the commit it read', async () => {
    const home = makeHome();
    const served = join(workDir, 'served/ferdous/broken.git');
    const main = git(served, 'rev-parse', 'main').trim();
    const slim = pushRewrittenBranch('ferdous/broken.git', 'slim');
    const before = fake.rewrites.length;

    const unconsented = await cli(home, ['repo', 'rewrite-main', 'slim', '--project', 'ferdous/broken']);
    expect(unconsented.code).toBe(1);
    expect(unconsented.stderr).toContain(
      `This replaces main of ferdous/broken (now ${main.slice(0, 7)}) with the branch slim (${slim.slice(0, 7)}).`,
    );
    expect(unconsented.stderr).toContain('must be cloned again');
    expect(unconsented.stderr).toContain('add --accept-history-rewrite');
    expect(fake.rewrites).toHaveLength(before);

    const rewritten = await cli(home, [
      'repo',
      'rewrite-main',
      'slim',
      '--project=ferdous/broken',
      '--accept-history-rewrite',
    ]);
    expect(rewritten.stderr).not.toContain('ghostbuild:');
    expect(rewritten.code).toBe(0);
    expect(fake.rewrites.at(-1)).toEqual({ project: 'proj-broken', branch: 'slim', commit: slim, expected: main });
    expect(rewritten.stdout).toContain(
      `main of ferdous/broken is now ${slim.slice(0, 7)} (it was ${main.slice(0, 7)}). It is publishing now.\n`,
    );
    expect(rewritten.stdout).toContain('Follow the publish: ghostbuild run watch --project ferdous/broken\n');
    expect(git(served, 'rev-parse', 'main').trim()).toBe(slim);

    // main is there already.
    const again = await cli(home, ['repo', 'rewrite-main', 'slim', '--project', 'ferdous/broken']);
    expect(again.stderr).toContain('is already at slim');

    // A branch that only adds to main is an ordinary publish: no copy needs resetting.
    const local = mkdtempSync(join(workDir, 'ahead-'));
    git(local, 'init', '-q', '-b', 'ahead');
    git(local, 'fetch', '-q', served, 'main');
    git(local, 'reset', '-q', '--hard', 'FETCH_HEAD');
    writeFileSync(join(local, 'more.txt'), 'more\n');
    git(local, 'add', '-A');
    git(local, 'commit', '-q', '-m', 'More');
    git(local, 'push', '-q', served, 'ahead:refs/heads/ahead');
    git(served, 'update-server-info');
    const ahead = await cli(home, [
      'repo',
      'rewrite-main',
      'ahead',
      '--project=ferdous/broken',
      '--accept-history-rewrite',
    ]);
    expect(ahead.code).toBe(0);
    expect(ahead.stdout).toContain('ahead only added to main, so nothing was rewritten: this was an ordinary publish.');
    expect(ahead.stdout).not.toContain('git reset --hard');
  });

  it('refuses main itself, a branch that isn’t there, and anyone but the owner, and says why the server refused', async () => {
    const home = makeHome();
    const before = fake.rewrites.length;

    const main = await cli(home, ['repo', 'rewrite-main', 'main', '--project', 'ferdous/broken']);
    expect(main.stderr).toContain('not main itself');
    const missing = await cli(home, ['repo', 'rewrite-main', 'gone', '--project', 'ferdous/broken']);
    expect(missing.stderr).toContain('ferdous/broken has no branch "gone". Push the new history to it first');
    const viewer = await cli(home, ['repo', 'rewrite-main', 'slim', '--project', 'ferdous/alpha']);
    expect(viewer.stderr).toContain("You can't change ferdous/alpha. Only its owner can rewrite its main.");
    expect(fake.rewrites).toHaveLength(before);

    // An editor who doesn't own it: GhostBuild says no.
    pushRewrittenBranch('sara/alpha.git', 'slim');
    const editor = await cli(home, [
      'repo',
      'rewrite-main',
      'slim',
      '--project',
      'sara/alpha',
      '--accept-history-rewrite',
    ]);
    expect(editor.code).toBe(1);
    expect(editor.stderr).toContain('Only the project’s owner, or one of its team’s admins, can rewrite its main.');
    expect(editor.stderr).toContain('HTTP 403');

    // main moved after the command read it: nothing changes, and the person is told.
    pushRewrittenBranch('ferdous/broken.git', 'slimmer');
    fake.rewriteRefusal = { status: 409, error: 'main has changed since you read it, so it was left as it is.' };
    try {
      const stale = await cli(home, ['repo', 'rewrite-main', 'slimmer', '--accept-history-rewrite']);
      // Outside a clone, the project must be named.
      expect(stale.stderr).toContain('Name a project');
      const named = await cli(home, [
        'repo',
        'rewrite-main',
        'slimmer',
        '--project',
        'ferdous/broken',
        '--accept-history-rewrite',
      ]);
      expect(named.code).toBe(1);
      expect(named.stderr).toContain('main has changed since you read it, so it was left as it is. (HTTP 409)');
    } finally {
      fake.rewriteRefusal = null;
    }
  });

  it('forks a project into a copy of your own, and clones the copy with --clone', async () => {
    const home = makeHome();
    const named = await cli(home, [
      'repo',
      'fork',
      'maria/recipes',
      '--name',
      'My recipes',
      '--account',
      "Sara's sites",
    ]);
    expect(named.code).toBe(0);
    expect(named.stdout).toContain('Created sara/my-recipes\n');
    expect(fake.copies.at(-1)).toEqual({ project: 'proj-recipes', name: 'My recipes', account: "Sara's sites" });
    expect(existsSync(join(home, 'Code'))).toBe(false);

    expect((await cli(home, ['auth', 'setup-git'])).code).toBe(0);
    const cloned = await cli(home, ['repo', 'fork', 'maria/recipes', '--clone']);
    expect(cloned.stderr).not.toContain('ghostbuild:');
    expect(cloned.code).toBe(0);
    expect(fake.copies.at(-1)).toEqual({ project: 'proj-recipes' });
    const target = join(home, 'Code/sara/recipes');
    expect(cloned.stdout).toContain('Created sara/recipes\n');
    expect(cloned.stdout).toContain(`Cloned sara/recipes into ${target}`);
    expect(readFileSync(join(target, 'index.html'), 'utf8')).toBe('<h1>alpha</h1>\n');
    expect(git(target, 'remote', 'get-url', 'origin').trim()).toBe(`${fake.host}/sara/recipes.git`);
    expect(git(target, 'remote', 'get-url', 'upstream').trim()).toBe(`${fake.host}/maria/recipes.git`);
  });

  it('resolves OWNER/NAME first, then a unique name, then ACCOUNT/NAME, then an id', async () => {
    const home = makeHome();
    const full = await cli(home, ['repo', 'view', 'ferdous/alberta-plan-glossary', '--json']);
    expect(JSON.parse(full.stdout)).toEqual({
      id: 'proj-beta',
      name: 'Alberta plan glossary',
      fullName: 'ferdous/alberta-plan-glossary',
      account: 'Personal',
      role: 'edit',
      visibility: 'private',
      gitUrl: `${fake.host}/ferdous/alberta-plan-glossary.git`,
      siteUrl: null,
      lastPublishState: 'failed',
    });

    const shown = await cli(home, ['repo', 'view', 'ferdous/alberta-plan-glossary']);
    expect(shown.stdout).toMatch(/^name:\s+ferdous\/alberta-plan-glossary$/m);
    expect(shown.stdout).toMatch(/^title:\s+Alberta plan glossary$/m);
    expect(shown.stdout).toMatch(new RegExp(`^git:\\s+${fake.host}/ferdous/alberta-plan-glossary\\.git$`, 'm'));

    // A bare name is its OWNER/NAME's last part or the project's own name, when only one project has it.
    for (const bare of ['alberta-plan-glossary', 'Alberta plan glossary']) {
      expect((await cli(home, ['repo', 'view', bare])).stdout).toMatch(/^id:\s+proj-beta$/m);
    }
    const ambiguous = await cli(home, ['repo', 'view', 'alpha']);
    expect(ambiguous.code).toBe(1);
    expect(ambiguous.stderr).toContain("sara/alpha  (Sara's sites)");
    expect(ambiguous.stderr).toContain('ferdous/alpha  (Personal)');
    expect(ambiguous.stderr).toContain('proj-alpha-legacy  (sara/alpha)');

    // The full name wins over the ACCOUNT/NAME it shares.
    expect((await cli(home, ['repo', 'view', 'sara/alpha'])).stdout).toMatch(/^id:\s+proj-alpha-sara$/m);
    expect((await cli(home, ['repo', 'view', 'Personal/alpha'])).stdout).toMatch(/^id:\s+proj-alpha-personal$/m);

    const legacy = await cli(home, ['repo', 'view', "Sara's sites/Old site"]);
    expect(legacy.stdout).toMatch(/^name:\s+proj-old$/m);
    expect(legacy.stdout).toContain(`${fake.host}/git/proj-old.git`);

    expect((await cli(home, ['repo', 'view', 'proj-alpha-legacy'])).stdout).toMatch(/role:\s+edit/);

    const missing = await cli(home, ['repo', 'view', 'gamma']);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('No project "gamma"');
  });

  it('clones into ~/Code/<owner>/<name> by default, and the clone names its project', async () => {
    const home = makeHome();
    expect((await cli(home, ['auth', 'setup-git'])).code).toBe(0);
    const result = await cli(home, ['repo', 'clone', 'sara/alpha']);
    const target = join(home, 'Code/sara/alpha');
    expect(result.stderr).not.toContain('ghostbuild:');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`Cloned sara/alpha into ${target}`);
    expect(readFileSync(join(target, 'index.html'), 'utf8')).toBe('<h1>alpha</h1>\n');
    expect(git(target, 'remote', 'get-url', 'origin').trim()).toBe(`${fake.host}/sara/alpha.git`);

    const view = await cli(home, ['repo', 'view'], { cwd: target });
    expect(view.code).toBe(0);
    expect(view.stdout).toMatch(/id:\s+proj-alpha-sara/);

    // Without a full name: the old address, in <account>/<name> made folder-safe; its clone is recognised too.
    const legacy = await cli(home, ['repo', 'clone', 'proj-old']);
    const legacyTarget = join(home, 'Code/sara-s-sites/old-site');
    expect(legacy.stdout).toContain(`Cloned proj-old into ${legacyTarget}`);
    expect(git(legacyTarget, 'remote', 'get-url', 'origin').trim()).toBe(`${fake.host}/git/proj-old.git`);
    expect((await cli(home, ['repo', 'view'], { cwd: legacyTarget })).stdout).toMatch(/id:\s+proj-old/);
  });

  it('clones under the configured clone-dir, which GHOSTBUILD_CLONE_DIR and DIR override', async () => {
    const home = makeHome();
    expect((await cli(home, ['auth', 'setup-git'])).code).toBe(0);
    expect((await cli(home, ['config', 'get', 'clone-dir'])).stdout).toBe('~/Code\n');
    expect((await cli(home, ['config', 'set', 'clone-dir', '~/work'])).code).toBe(0);
    expect(readFileSync(join(home, '.config/ghostbuild/config'), 'utf8')).toBe('clone-dir=~/work\n');
    expect((await cli(home, ['config', 'list'])).stdout).toBe('clone-dir=~/work\n');

    const configured = await cli(home, ['repo', 'clone', 'ferdous/alberta-plan-glossary']);
    expect(configured.stdout).toContain(`into ${join(home, 'work/ferdous/alberta-plan-glossary')}`);
    expect(existsSync(join(home, 'work/ferdous/alberta-plan-glossary/index.html'))).toBe(true);

    const fromEnvironment = await cli(home, ['repo', 'clone', 'alberta-plan-glossary'], {
      env: { GHOSTBUILD_CLONE_DIR: '~/elsewhere' },
    });
    expect(fromEnvironment.stdout).toContain(`into ${join(home, 'elsewhere/ferdous/alberta-plan-glossary')}`);
    expect(existsSync(join(home, 'elsewhere/ferdous/alberta-plan-glossary/index.html'))).toBe(true);

    const explicit = await cli(home, ['repo', 'clone', 'ferdous/alberta-plan-glossary', '~/here'], {
      env: { GHOSTBUILD_CLONE_DIR: '~/x' },
    });
    expect(explicit.stdout).toContain(`into ${join(home, 'here')}`);
    expect(existsSync(join(home, 'here/index.html'))).toBe(true);
  });

  /** A repository with two commits on "work" (not main), plus a change that isn't committed. */
  function repositoryWithHistory(home: string, folder: string) {
    const repo = join(home, folder);
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'work');
    writeFileSync(join(repo, 'index.html'), '<p>one</p>\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'One');
    writeFileSync(join(repo, 'index.html'), '<p>two</p>\n');
    git(repo, 'commit', '-q', '-am', 'Two');
    writeFileSync(join(repo, 'draft.txt'), 'not committed\n');
    return repo;
  }

  it('makes an empty project from a repository and pushes its whole history to main with --push', async () => {
    const home = makeHome();
    expect((await cli(home, ['auth', 'setup-git'])).code).toBe(0);
    const repo = repositoryWithHistory(home, 'pushed');

    const result = await cli(home, ['repo', 'create', 'pushed site', '--account', "Sara's sites", '--push'], {
      cwd: repo,
    });
    expect(result.stderr).not.toContain('ghostbuild:');
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("changes that aren't committed");
    expect(result.stdout).toContain('Created sara/pushed-site.\n');
    expect(result.stdout).toContain('Added the git remote "ghostbuild".');
    expect(result.stdout).toContain('Pushed your history to main. It is publishing now.');
    expect(result.stdout).toContain('Follow the publish: ghostbuild run watch --project sara/pushed-site\n');

    const request = fake.uploads.at(-1)!;
    expect(request.query.get('name')).toBe('pushed site');
    expect(request.query.get('account')).toBe("Sara's sites");
    expect(request.query.get('empty')).toBe('1');
    expect(request.body.length).toBe(0);

    // The project's repository has exactly the local history, on main and nothing else.
    const served = join(workDir, 'served/sara/pushed-site.git');
    expect(git(served, 'for-each-ref', '--format=%(refname)').trim()).toBe('refs/heads/main');
    expect(git(served, 'rev-parse', 'main').trim()).toBe(git(repo, 'rev-parse', 'HEAD').trim());
    expect(git(served, 'log', '--format=%s', 'main').trim().split('\n')).toEqual(['Two', 'One']);
    expect(git(repo, 'remote', 'get-url', 'ghostbuild').trim()).toBe(`${fake.host}/sara/pushed-site.git`);
    // The local branch now follows the project's main.
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'work@{upstream}').trim()).toBe('ghostbuild/main');
  });

  it('without --push, makes the project empty and says how to push; --remote names the remote', async () => {
    const home = makeHome();
    const repo = repositoryWithHistory(home, 'later');
    git(repo, 'remote', 'add', 'ghostbuild', 'https://example.com/elsewhere.git');
    const before = fake.uploads.length;

    const clash = await cli(home, ['repo', 'create', 'later'], { cwd: repo });
    expect(clash.code).toBe(1);
    expect(clash.stderr).toContain(
      'This repository already has a git remote "ghostbuild" (https://example.com/elsewhere.git). Choose another name with --remote NAME.',
    );
    expect(fake.uploads).toHaveLength(before);
    expect((await cli(home, ['repo', 'create', 'later', '--remote', 'bad name'], { cwd: repo })).code).toBe(1);
    expect(fake.uploads).toHaveLength(before);

    const result = await cli(home, ['repo', 'create', 'later', '--remote', 'chef', '--source', repo]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Created sara/later.\n');
    expect(result.stdout).toContain('Added the git remote "chef".');
    expect(result.stdout).toContain(`  git push -u chef HEAD:main (in ${repo})\n`);
    expect(result.stdout).toContain('Then follow the publish: ghostbuild run watch --project sara/later\n');
    expect(fake.uploads.at(-1)!.query.get('empty')).toBe('1');
    expect(git(repo, 'remote', 'get-url', 'chef').trim()).toBe(`${fake.host}/sara/later.git`);
    expect(git(repo, 'remote', 'get-url', 'ghostbuild').trim()).toBe('https://example.com/elsewhere.git');
    expect(git(join(workDir, 'served/sara/later.git'), 'for-each-ref').trim()).toBe('');
  });

  it("uploads a git repository's files as a zip when it has no commits yet, and adds the remote", async () => {
    const home = makeHome();
    const repo = join(home, 'site');
    mkdirSync(join(repo, 'src'), { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'index.html'), '<p>hi</p>\n');
    writeFileSync(join(repo, 'src/app.js'), 'export {};\n');
    writeFileSync(join(repo, '.gitignore'), '.env\n');
    writeFileSync(join(repo, '.env'), 'SECRET=1\n');

    const result = await cli(home, ['repo', 'create', 'my site', '--account', "Sara's sites", '--push'], { cwd: repo });
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('Nothing to push');
    expect(result.stderr).toContain('Uploading the current folder');
    expect(result.stdout).toContain('Created sara/my-site. It is publishing now.');
    expect(result.stdout).toContain('ghostbuild run watch --project sara/my-site');
    expect(result.stdout).toContain('git fetch ghostbuild && git reset ghostbuild/main');

    const upload = fake.uploads.at(-1)!;
    expect(upload.contentType).toBe('application/zip');
    expect(upload.query.get('name')).toBe('my site');
    expect(upload.query.get('account')).toBe("Sara's sites");
    expect(upload.query.get('empty')).toBeNull();
    const extracted = await extractZip(upload.body, {
      maxFiles: 100,
      maxFileBytes: 1024 * 1024,
      maxTotalBytes: 10 * 1024 * 1024,
    });
    const files = extracted.map((entry) => entry.path).sort();
    expect(files).toEqual(['.gitignore', 'index.html', 'src/app.js']);
    const indexEntry = extracted.find((entry) => entry.path === 'index.html')!;
    expect(new TextDecoder().decode(indexEntry.bytes)).toBe('<p>hi</p>\n');
    expect(git(repo, 'remote', 'get-url', 'ghostbuild').trim()).toBe(`${fake.host}/sara/my-site.git`);
    // The folder's own repository is untouched: still no commits, nothing staged.
    expect(spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '-q', 'HEAD']).status).not.toBe(0);
  });

  it('uploads a plain folder without its ignored files', async () => {
    const home = makeHome();
    const folder = join(home, 'plain');
    mkdirSync(join(folder, 'node_modules/x'), { recursive: true });
    writeFileSync(join(folder, 'index.html'), '<p>plain</p>\n');
    writeFileSync(join(folder, '.gitignore'), 'node_modules\n.dev.vars\n');
    writeFileSync(join(folder, '.dev.vars'), 'KEY=1\n');
    writeFileSync(join(folder, 'node_modules/x/index.js'), '\n');

    const result = await cli(home, ['repo', 'create', 'plain', '--source', folder]);
    expect(result.code).toBe(0);
    expect(result.stderr).not.toContain('Uploading the current folder');
    expect(result.stdout).toContain('Created proj-new.');
    expect(result.stdout).toContain('ghostbuild repo clone proj-new');
    const extracted = await extractZip(fake.uploads.at(-1)!.body, {
      maxFiles: 100,
      maxFileBytes: 1024 * 1024,
      maxTotalBytes: 10 * 1024 * 1024,
    });
    expect(extracted.map((entry) => entry.path).sort()).toEqual(['.gitignore', 'index.html']);
  });

  it('deletes a project only when --yes is passed', async () => {
    const home = makeHome();
    const before = fake.deletes.length;
    const unconfirmed = await cli(home, ['repo', 'delete', 'ferdous/alberta-plan-glossary']);
    expect(unconfirmed.code).toBe(1);
    expect(unconfirmed.stderr).toContain('--yes');
    expect(fake.deletes).toHaveLength(before);

    const deleted = await cli(home, ['repo', 'delete', 'ferdous/alberta-plan-glossary', '--yes']);
    expect(deleted.code).toBe(0);
    expect(deleted.stdout).toContain('Deleted ferdous/alberta-plan-glossary');
    expect(fake.deletes.at(-1)).toBe('proj-beta');
  });

  it('lists and deletes branches via ghostbuild branch', async () => {
    const home = makeHome();
    const listed = await cli(home, ['branch', 'list', '-R', 'ferdous/alberta-plan-glossary']);
    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain('main');
    expect(listed.stdout).toContain('feature');

    const listedJson = await cli(home, ['branch', 'list', '-R', 'ferdous/alberta-plan-glossary', '--json']);
    expect(listedJson.code).toBe(0);
    expect(JSON.parse(listedJson.stdout)).toMatchObject({ defaultBranch: 'main' });

    const deleted = await cli(home, ['branch', 'delete', 'feature', '-R', 'ferdous/alberta-plan-glossary']);
    expect(deleted.code).toBe(0);
    expect(deleted.stdout).toContain('Deleted branch feature');
    expect(fake.deletedBranches.at(-1)).toBe('proj-beta:feature');

    const refusedMain = await cli(home, ['branch', 'delete', 'main', '-R', 'ferdous/alberta-plan-glossary']);
    expect(refusedMain.code).toBe(1);
  });
});

describe('ghostbuild run', { timeout: 30_000 }, () => {
  it('lists runs with a header and short commits', async () => {
    const result = await cli(makeHome(), ['run', 'list', 'ferdous/alberta-plan-glossary']);
    expect(result.code).toBe(0);
    const lines = result.stdout.trimEnd().split('\n');
    expect(lines[0]).toMatch(/^STATE\s+KIND\s+BRANCH\s+COMMIT\s+UPDATED\s+ID$/);
    expect(lines[1]).toMatch(/^failed\s+production\s+main\s+abcdef1\s+2026-10-27T10:00:00Z\s+run-2$/);
    expect(lines).toHaveLength(3);
  });

  it('prints the newest run and its log', async () => {
    const home = makeHome();
    const view = await cli(home, ['run', 'view', '--project', 'alberta-plan-glossary']);
    expect(view.stdout).toMatch(/state:\s+failed/);
    expect(view.stdout).toContain('--log');

    const log = await cli(home, ['run', 'view', '--project', 'ferdous/alberta-plan-glossary', '--log']);
    expect(log).toMatchObject({ code: 0, stdout: 'npm run build\nError: Cannot find module "./missing"\n' });

    const older = await cli(home, ['run', 'view', 'run-1', '--project', 'proj-beta']);
    expect(older.stdout).toMatch(/branch:\s+feature/);
  });

  it("shows where a run can be seen: a preview's address, or the site for a publish", async () => {
    const home = makeHome();
    const preview = await cli(home, ['run', 'view', 'run-1', '--project', 'proj-beta']);
    expect(preview.stdout).toMatch(/^url:\s+https:\/\/feature-glossary\.ferdous\.workers\.dev$/m);
    // A failed publish has no address, and the project has no site.
    expect((await cli(home, ['run', 'view', '--project', 'proj-beta'])).stdout).not.toContain('url:');
    // A server from before the address sends no url column: no url, and the id is read whole.
    const older = await cli(home, ['run', 'view', '--project', 'ferdous/broken']);
    expect(older.stdout).toMatch(/^id:\s+run-b$/m);
    expect(older.stdout).not.toContain('url:');
  });

  it('watches until the run finishes and exits by its outcome', async () => {
    const home = makeHome();
    const succeeded = await cli(home, ['run', 'watch', '--project', 'watched', '--interval', '0']);
    expect(succeeded.code).toBe(0);
    const lines = succeeded.stdout.trimEnd().split('\n');
    expect(lines.slice(0, -1).map((line) => line.split(/\s+/)[1])).toEqual(['queued', 'building', 'succeeded']);
    expect(lines.at(-1)).toBe('Live at https://watched.ferdous.workers.dev');

    const preview = await cli(home, ['run', 'watch', 'run-1', '--project', 'proj-beta', '--interval', '0']);
    expect(preview.code).toBe(0);
    expect(preview.stdout).toMatch(/succeeded {2}preview feature 1234567\nPreview at https:\/\/feature-glossary\./);

    // gh's -R names the project too.
    const failed = await cli(home, ['run', 'watch', '-R', 'broken', '--interval', '0']);
    expect(failed.code).toBe(1);
    expect(failed.stdout).toContain('ghostbuild run view run-b --project ferdous/broken --log');
  });

  it('exits 0 immediately when watching a code-only commit with no web app or ghostbuild.json', async () => {
    const home = makeHome();
    expect((await cli(home, ['auth', 'setup-git'])).code).toBe(0);
    expect((await cli(home, ['repo', 'clone', 'ferdous/alberta-plan-glossary'])).code).toBe(0);
    const clone = join(home, 'Code/ferdous/alberta-plan-glossary');
    git(clone, 'rm', '-q', 'index.html');
    writeFileSync(join(clone, 'README.md'), '# Notes\n');
    git(clone, 'add', 'README.md');
    git(clone, 'commit', '-q', '-m', 'Code only');
    const head = git(clone, 'rev-parse', 'HEAD').trim();
    const watched = await cli(home, ['run', 'watch', '--interval', '0'], { cwd: clone });
    expect(watched.code).toBe(0);
    expect(watched.stdout).toContain(`Saved ${head.slice(0, 7)} as code`);
  });

  it("browse opens the current branch's preview in a clone, and the site on main", async () => {
    const home = makeHome();
    expect((await cli(home, ['auth', 'setup-git'])).code).toBe(0);
    expect((await cli(home, ['repo', 'clone', 'ferdous/alberta-plan-glossary'])).code).toBe(0);
    const clone = join(home, 'Code/ferdous/alberta-plan-glossary');
    const browse = () => cli(home, ['browse', '--no-browser'], { cwd: clone });

    // The project has no site yet, so main opens the projects page.
    expect((await browse()).stdout).toBe(`${fake.host}/\n`);
    git(clone, 'switch', '-q', '-c', 'feature');
    expect(await browse()).toMatchObject({ code: 0, stdout: 'https://feature-glossary.ferdous.workers.dev\n' });
    git(clone, 'switch', '-q', '-c', 'unbuilt');
    const unbuilt = await browse();
    expect(unbuilt.stdout).toBe(`${fake.host}/\n`);
    expect(unbuilt.stderr).toContain('No preview of unbuilt to open yet');
    // Naming the project opens its site wherever you are.
    expect((await cli(home, ['browse', 'proj-beta', '--no-browser'], { cwd: clone })).stdout).toBe(`${fake.host}/\n`);
  });

  it('reruns the newest publish', async () => {
    const result = await cli(makeHome(), ['run', 'rerun', '--project', 'ferdous/alberta-plan-glossary']);
    expect(result.code).toBe(0);
    expect(fake.reruns.at(-1)).toBe('proj-beta:run-2');
    expect(result.stdout).toContain('Started publish run-3');
  });
});

describe('ghostbuild install and skill', () => {
  it('keeps the bundled skill identical to public/cli/SKILL.md', async () => {
    const home = makeHome();
    const result = await cli(home, ['skill', 'install', '--dir', join(home, 'skills')]);
    expect(result.code).toBe(0);
    expect(readFileSync(join(home, 'skills/ghostbuild/SKILL.md'), 'utf8')).toBe(
      readFileSync(join(rootDir, 'public/cli/SKILL.md'), 'utf8'),
    );
    expect(readFileSync(join(rootDir, 'plugin/skills/ghostbuild/SKILL.md'), 'utf8')).toBe(
      readFileSync(join(rootDir, 'public/cli/SKILL.md'), 'utf8'),
    );
    // Marked as ghostbuild's own, so a tool syncing a person's skills leaves it to each computer's ghostbuild.
    expect(readFileSync(join(home, 'skills/ghostbuild/.managed-by-ghostbuild'), 'utf8')).toBe('');
  });

  it('has Agent Skills frontmatter: a lowercase-hyphen name matching its folder, and when to use it', () => {
    const skill = readFileSync(join(rootDir, 'public/cli/SKILL.md'), 'utf8');
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(skill)?.[1] ?? '';
    const fields = Object.fromEntries(
      frontmatter
        .split('\n')
        .map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]),
    );
    expect(Object.keys(fields).sort()).toEqual(['description', 'name']);
    expect(fields.name).toBe('ghostbuild');
    expect(fields.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(fields.description.length).toBeLessThanOrEqual(1024);
    expect(fields.description).toContain('Use when');
    expect(fields.description).not.toMatch(/[<>]/);
  });

  it('writes one copy to ~/.agents/skills and links Claude Code to it only when ~/.claude is there', async () => {
    const skill = readFileSync(join(rootDir, 'public/cli/SKILL.md'), 'utf8');
    const installed = (home: string) =>
      `Installed the ghostbuild skill: ${join(home, '.agents/skills/ghostbuild/SKILL.md')}\n`;
    const linked = (home: string) =>
      `Linked ${join(home, '.claude/skills/ghostbuild')} -> ${join(home, '.agents/skills/ghostbuild')}\n`;

    const bare = makeHome();
    const generic = await cli(bare, ['skill', 'install']);
    expect(generic).toMatchObject({ code: 0, stdout: installed(bare) });
    expect(readFileSync(join(bare, '.agents/skills/ghostbuild/SKILL.md'), 'utf8')).toBe(skill);
    expect(existsSync(join(bare, '.claude'))).toBe(false);
    expect(existsSync(join(bare, '.codex'))).toBe(false);

    const claude = makeHome();
    mkdirSync(join(claude, '.claude'));
    const both = await cli(claude, ['skill', 'install']);
    expect(both).toMatchObject({ code: 0, stdout: installed(claude) + linked(claude) });
    const link = join(claude, '.claude/skills/ghostbuild');
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(realpathSync(link)).toBe(realpathSync(join(claude, '.agents/skills/ghostbuild')));
    expect(readFileSync(join(link, 'SKILL.md'), 'utf8')).toBe(skill);
    // Installing again replaces the link.
    expect(await cli(claude, ['skill', 'install'])).toMatchObject({
      code: 0,
      stdout: installed(claude) + linked(claude),
    });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);

    // Antigravity (~/.gemini) gets linked into ~/.gemini/config/skills/ghostbuild when ~/.gemini exists.
    const agy = makeHome();
    mkdirSync(join(agy, '.gemini'));
    const agyInstalled = await cli(agy, ['skill', 'install']);
    const agyLink = join(agy, '.gemini/config/skills/ghostbuild');
    expect(agyInstalled.code).toBe(0);
    expect(agyInstalled.stdout).toContain(`Linked ${agyLink} -> ${join(agy, '.agents/skills/ghostbuild')}`);
    expect(lstatSync(agyLink).isSymbolicLink()).toBe(true);
    expect(realpathSync(agyLink)).toBe(realpathSync(join(agy, '.agents/skills/ghostbuild')));
    expect(existsSync(join(bare, '.gemini'))).toBe(false);

    // --dir writes only there.
    const only = await cli(claude, ['skill', 'install', '--dir', '~/mine']);
    expect(only.stdout).toBe(`Installed the ghostbuild skill: ${join(claude, 'mine/ghostbuild/SKILL.md')}\n`);
    const chosen = makeHome();
    mkdirSync(join(chosen, '.claude'));
    expect((await cli(chosen, ['skill', 'install', '--dir', '~/mine'])).code).toBe(0);
    expect(existsSync(join(chosen, '.agents'))).toBe(false);
    expect(existsSync(join(chosen, '.claude/skills'))).toBe(false);
  });

  it("replaces an earlier copy of the skill, removes the old Codex copy, and never deletes anyone else's files", async () => {
    const old = '---\nname: ghostbuild\ndescription: An older ghostbuild skill.\n---\n';
    const home = makeHome();
    for (const folder of ['.claude', '.codex']) {
      mkdirSync(join(home, folder, 'skills/ghostbuild'), { recursive: true });
      writeFileSync(join(home, folder, 'skills/ghostbuild/SKILL.md'), old);
    }
    // A copy this version wrote carries the marker, and is still only ours.
    writeFileSync(join(home, '.codex/skills/ghostbuild/.managed-by-ghostbuild'), '');
    mkdirSync(join(home, '.codex/skills/other'));
    const replaced = await cli(home, ['skill', 'install']);
    expect(replaced.code).toBe(0);
    expect(replaced.stdout).toContain(`Linked ${join(home, '.claude/skills/ghostbuild')} -> `);
    expect(replaced.stdout).toContain(`Removed the earlier copy ${join(home, '.codex/skills/ghostbuild')}`);
    expect(lstatSync(join(home, '.claude/skills/ghostbuild')).isSymbolicLink()).toBe(true);
    expect(existsSync(join(home, '.codex/skills/ghostbuild'))).toBe(false);
    expect(existsSync(join(home, '.codex/skills/other'))).toBe(true);

    // A folder holding anything else, or a SKILL.md that isn't ours, stays as it is.
    const foreign = makeHome();
    mkdirSync(join(foreign, '.claude/skills/ghostbuild'), { recursive: true });
    writeFileSync(join(foreign, '.claude/skills/ghostbuild/SKILL.md'), old);
    writeFileSync(join(foreign, '.claude/skills/ghostbuild/notes.txt'), 'mine\n');
    mkdirSync(join(foreign, '.codex/skills/ghostbuild'), { recursive: true });
    writeFileSync(join(foreign, '.codex/skills/ghostbuild/SKILL.md'), '---\nname: something-else\n---\n');
    const kept = await cli(foreign, ['skill', 'install']);
    expect(kept.code).toBe(0);
    expect(kept.stdout).toBe(
      `Installed the ghostbuild skill: ${join(foreign, '.agents/skills/ghostbuild/SKILL.md')}\n`,
    );
    expect(kept.stderr).toContain(`Left ${join(foreign, '.claude/skills/ghostbuild')} alone`);
    expect(lstatSync(join(foreign, '.claude/skills/ghostbuild')).isDirectory()).toBe(true);
    expect(readFileSync(join(foreign, '.claude/skills/ghostbuild/notes.txt'), 'utf8')).toBe('mine\n');
    expect(readFileSync(join(foreign, '.codex/skills/ghostbuild/SKILL.md'), 'utf8')).toContain('something-else');
  });

  it('installs the command and always the skill', async () => {
    const home = makeHome(false);
    mkdirSync(join(home, '.claude'));
    const bin = join(home, 'bin');
    const result = await runBash([INSTALLER], home, { env: { GHOSTBUILD_INSTALL_DIR: bin } });
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(statSync(join(bin, 'ghostbuild')).mode & 0o111).not.toBe(0);
    expect(existsSync(join(home, '.agents/skills/ghostbuild/SKILL.md'))).toBe(true);
    expect(existsSync(join(home, '.claude/skills/ghostbuild/SKILL.md'))).toBe(true);
    expect(lstatSync(join(home, '.claude/skills/ghostbuild')).isSymbolicLink()).toBe(true);
    expect(existsSync(join(home, '.codex'))).toBe(false);

    // Without any agent's folder, the skill still goes to ~/.agents/skills.
    const plain = makeHome(false);
    const plainResult = await runBash([INSTALLER], plain, { env: { GHOSTBUILD_INSTALL_DIR: join(plain, 'bin') } });
    expect(plainResult.code).toBe(0);
    expect(existsSync(join(plain, '.agents/skills/ghostbuild/SKILL.md'))).toBe(true);
    expect(result.stdout).toContain(`export PATH="${bin}:$PATH"`);
    expect(result.stdout.trimEnd().endsWith('Next: ghostbuild auth login')).toBe(true);
  });

  // shellcheck takes a few seconds over the whole CLI, more on a busy machine.
  it('passes shellcheck when it is installed', { timeout: 30_000 }, () => {
    const which = spawnSync('sh', ['-c', 'command -v shellcheck']);
    if (which.status !== 0) {
      return;
    }
    const checked = spawnSync('shellcheck', ['-s', 'bash', SCRIPT, INSTALLER], { encoding: 'utf8' });
    expect(checked.stdout).toBe('');
  });

  it('prints help for each command', async () => {
    const home = makeHome();
    for (const args of [
      ['help'],
      ['repo', 'create', '--help'],
      ['help', 'run', 'watch'],
      ['config', '--help'],
      ['repo', 'edit', '--help'],
      ['help', 'repo', 'fork'],
      ['help', 'repo', 'delete'],
      ['help', 'branch'],
      ['repo', 'list', '--help'],
      ['help', 'secret'],
      ['help', 'domain'],
      ['help', 'logs'],
      ['help', 'thread'],
      ['help', 'share'],
      ['help', 'skill'],
    ]) {
      const result = await cli(home, args);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Usage:');
    }
    expect((await cli(home, ['--version'])).stdout).toMatch(/^ghostbuild \d+\.\d+\.\d+\n$/);
  });

  it('manages secrets, custom domains, runtime logs, threads, and shares from the CLI', async () => {
    const home = makeHome();
    const project = 'ferdous/alberta-plan-glossary';

    expect((await cli(home, ['secret', 'list', '-R', project])).stdout).toContain('API_KEY');
    expect((await cli(home, ['secret', 'set', 'NEW_SECRET', 'val123', '-R', project])).stdout).toContain(
      'Saved secret NEW_SECRET',
    );
    expect((await cli(home, ['secret', 'delete', 'NEW_SECRET', '-R', project])).stdout).toContain(
      'Deleted secret NEW_SECRET',
    );

    expect((await cli(home, ['domain', 'list', '-R', project])).stdout).toContain('app.example.com');
    expect((await cli(home, ['domain', 'add', 'docs.example.com', '-R', project])).stdout).toContain(
      'Attached docs.example.com',
    );
    expect((await cli(home, ['domain', 'remove', 'docs.example.com', '-R', project])).stdout).toContain(
      'Removed docs.example.com',
    );

    expect((await cli(home, ['logs', '-R', project, '--since', '1h', '--errors'])).stdout).toContain('Boom');

    expect((await cli(home, ['thread', 'list', '-R', project])).stdout).toContain('Bug report');
    expect((await cli(home, ['thread', 'view', '1', '-R', project])).stdout).toContain('Bug report');
    expect((await cli(home, ['thread', 'create', 'New', 'issue', '-R', project])).stdout).toContain('Opened thread #2');
    expect((await cli(home, ['thread', 'reply', '1', 'On it', '-R', project])).stdout).toContain(
      'Replied to thread #1',
    );
    expect((await cli(home, ['thread', 'close', '1', '--reason', 'done', '-R', project])).stdout).toContain(
      'Closed thread #1',
    );
    expect((await cli(home, ['thread', 'reopen', '1', '-R', project])).stdout).toContain('Reopened thread #1');

    expect((await cli(home, ['share', 'list', '-R', project])).stdout).toContain('ben');
    expect((await cli(home, ['share', 'add', 'ben', '--role', 'edit', '-R', project])).stdout).toContain(
      'Shared ferdous/alberta-plan-glossary with Ben',
    );
    expect((await cli(home, ['share', 'remove', 'ben', '-R', project])).stdout).toContain('Removed ben');
  });
});
