import type { SecretFinding } from '~/lib/safety';
import { formatSecretFindingsSummary } from '~/lib/safety';
import { forEachConcurrently } from '~/lib/for-each-concurrently';

/**
 * High-confidence secret and `.env` file scanner for CloudChef repositories. Runs directly in the account runtime
 * Worker against Cloudflare Artifacts blobs (no container startup required) before publishing and before toggling a
 * private project to public.
 *
 * Security invariant: findings NEVER include the matched secret text — only path, line number, kind, and label.
 */

/** Shared HTTP timeout for control-plane safety scan calls. */
export const SAFETY_SCAN_TIMEOUT_MS = 60_000;
/**
 * Worker execution budget for one commit scan, leaving headroom inside `SAFETY_SCAN_TIMEOUT_MS` so an incomplete
 * scan returns an explicit fail-closed result instead of timing out silently.
 */
const DEFAULT_SCAN_BUDGET_MS = SAFETY_SCAN_TIMEOUT_MS - 3_000;
/** How many files are read at once: each read is a round trip of up to half a second. */
const FILES_AT_ONCE = 24;
/** Streaming UTF-8 decode chunk size so multi-megabyte text blobs scan with bounded peak string memory. */
const DECODE_CHUNK_BYTES = 256 * 1024;

const SKIPPED_PATH =
  /(^|\/)(node_modules|\.git|dist|build|\.cloudflare|\.next|coverage|vendor)\/|(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?)$|\.min\.(js|css)$/;

const TEXT_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'jsonc',
  'toml',
  'yaml',
  'yml',
  'html',
  'htm',
  'css',
  'scss',
  'md',
  'mdx',
  'txt',
  'sh',
  'bash',
  'zsh',
  'py',
  'rb',
  'go',
  'rs',
  'sql',
  'xml',
  'cfg',
  'conf',
  'ini',
  'properties',
  'env',
  'vars',
]);

const EXTENSIONLESS_TEXT_FILES = new Set(['dockerfile', 'makefile', 'procfile', 'caddyfile', 'wrangler']);

type SecretRule = {
  label: string;
  pattern: RegExp;
  ignore?: (match: string, line: string) => boolean;
};

const PLACEHOLDER_HINT = /(example|placeholder|your[_-]|dummy|fake|sample|test[_-]key|xxxx|000000|redacted)/i;

const SECRET_RULES: readonly SecretRule[] = [
  {
    label: 'private key',
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  },
  {
    label: 'Anthropic API key',
    pattern: /\bsk-ant-(?:api\d{2}-)?[A-Za-z0-9_-]{20,}\b/g,
    ignore: (match) => PLACEHOLDER_HINT.test(match),
  },
  {
    label: 'OpenAI API key',
    pattern: /\bsk-(?:proj-|svcacct-)[A-Za-z0-9_-]{20,}\b|\bsk-[A-Za-z0-9]{48}\b/g,
    ignore: (match) => PLACEHOLDER_HINT.test(match),
  },
  {
    label: 'Stripe live secret key',
    pattern: /\b[sr]k_live_[0-9A-Za-z]{24,}\b/g,
    ignore: (match) => PLACEHOLDER_HINT.test(match),
  },
  {
    label: 'GitHub token',
    pattern: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
    ignore: (match) => PLACEHOLDER_HINT.test(match),
  },
  {
    label: 'AWS access key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    ignore: (match) => match === 'AKIAIOSFODNN7EXAMPLE' || PLACEHOLDER_HINT.test(match),
  },
  {
    label: 'Google API key',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    ignore: (match) => PLACEHOLDER_HINT.test(match),
  },
  {
    label: 'Slack token',
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{15,}\b/g,
    ignore: (match) => PLACEHOLDER_HINT.test(match),
  },
  {
    label: 'SendGrid API key',
    pattern: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g,
    ignore: (match) => PLACEHOLDER_HINT.test(match),
  },
];

/**
 * `.env`, `.env.*`, `.dev.vars`, `.dev.vars.*` (except example/sample/template files), and private key files at any
 * depth. Shared with `ProjectRepositories` so push refusals and safety scans agree on secret file paths.
 */
export function isSecretFilePath(path: string): boolean {
  const lower = path.toLowerCase();
  if (/(^|\/)(\.env|\.dev\.vars)(\.[^/]*)?$/.test(lower)) {
    return !/(^|\/)(\.env|\.dev\.vars)\.(example|sample|template|schema|defaults)$/.test(lower);
  }
  return /(^|\/)(id_rsa|id_ed25519|[^/]+\.(pem|p12|pfx)|[^/]*private[^/]*\.key)$/.test(lower);
}

function secretFileLabel(path: string): string {
  const base = path.split('/').pop() ?? path;
  if (/^\.env|^\.dev\.vars/i.test(base)) {
    return 'local environment file';
  }
  return 'private key file';
}

function isScannableTextPath(path: string): boolean {
  if (SKIPPED_PATH.test(path)) {
    return false;
  }
  const base = (path.split('/').pop() ?? '').toLowerCase();
  if (!base || base.startsWith('.')) {
    return false;
  }
  const dot = base.lastIndexOf('.');
  if (dot < 0) {
    return EXTENSIONLESS_TEXT_FILES.has(base);
  }
  return TEXT_EXTENSIONS.has(base.slice(dot + 1));
}

function looksBinary(bytes: Uint8Array): boolean {
  const sample = Math.min(bytes.length, 4096);
  for (let i = 0; i < sample; i += 1) {
    if (bytes[i] === 0) {
      return true;
    }
  }
  return false;
}

function scanLineForSecrets(path: string, line: string, lineNumber: number, findings: SecretFinding[]): void {
  if (line.length === 0) {
    return;
  }
  for (const rule of SECRET_RULES) {
    for (const match of line.matchAll(rule.pattern)) {
      if (rule.ignore?.(match[0], line)) {
        continue;
      }
      findings.push({
        path,
        line: lineNumber,
        kind: 'secret_value',
        label: rule.label,
      });
      break;
    }
  }
}

/** Scans a single text file's contents and returns all high-confidence secret findings (never echoing the secret value). */
export function scanTextForSecrets(path: string, content: string): SecretFinding[] {
  if (SKIPPED_PATH.test(path)) {
    return [];
  }
  const findings: SecretFinding[] = [];
  let lineNumber = 1;
  let start = 0;
  while (start <= content.length) {
    const end = content.indexOf('\n', start);
    const rawLine = end === -1 ? content.slice(start) : content.slice(start, end);
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    scanLineForSecrets(path, line, lineNumber, findings);
    if (end === -1) {
      break;
    }
    start = end + 1;
    lineNumber += 1;
  }
  return findings;
}

/** Streams UTF-8 decoding in fixed slices so large text blobs are scanned completely without skipping lines or bytes. */
function scanBytesForSecrets(path: string, bytes: Uint8Array): SecretFinding[] {
  if (bytes.length === 0 || looksBinary(bytes) || SKIPPED_PATH.test(path)) {
    return [];
  }
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const findings: SecretFinding[] = [];
  let lineNumber = 1;
  let carry = '';

  for (let offset = 0; offset < bytes.length; offset += DECODE_CHUNK_BYTES) {
    const isLast = offset + DECODE_CHUNK_BYTES >= bytes.length;
    const chunk = decoder.decode(bytes.subarray(offset, offset + DECODE_CHUNK_BYTES), { stream: !isLast });
    const text = carry + chunk;
    let start = 0;
    for (;;) {
      const end = text.indexOf('\n', start);
      if (end === -1) {
        carry = text.slice(start);
        break;
      }
      const rawLine = text.slice(start, end);
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      scanLineForSecrets(path, line, lineNumber, findings);
      lineNumber += 1;
      start = end + 1;
    }
  }

  if (carry.length > 0) {
    const line = carry.endsWith('\r') ? carry.slice(0, -1) : carry;
    scanLineForSecrets(path, line, lineNumber, findings);
  }
  return findings;
}

type ScannableTree = { commit: { hash: string }; files: { path: string; mode: string; oid: string }[] };

export type ScannableRepoStore = {
  readTreeAt(repo: string, ref: string): Promise<ScannableTree>;
  withBlobReader<T>(repo: string, operation: (read: (oid: string) => Promise<Uint8Array>) => Promise<T>): Promise<T>;
};

export type SecretScanResult = {
  commit: string | null;
  findings: SecretFinding[];
  /** False when any eligible text file could not be read or the Worker execution budget ran out before finishing. */
  complete: boolean;
  /** Number of eligible text files that were not scanned. */
  skippedFiles: number;
  /** Number of eligible text files scanned. */
  scannedFiles: number;
};

/**
 * Scans every eligible file in a repository commit for committed secret files and hardcoded secret values directly
 * against Artifacts blobs. Reports explicit completeness metadata so callers fail closed if a blob is unreadable or
 * the Worker execution budget expires instead of silently reporting clean. `options.tree` is the commit's tree when the
 * caller already read it.
 */
export async function scanRepositoryCommit(
  store: ScannableRepoStore,
  repo: string,
  ref: string,
  options?: { budgetMs?: number; now?: () => number; tree?: ScannableTree },
): Promise<SecretScanResult> {
  const now = options?.now ?? (() => Date.now());
  const budgetMs = options?.budgetMs ?? DEFAULT_SCAN_BUDGET_MS;
  const deadline = now() + budgetMs;

  const tree = options?.tree ?? (await store.readTreeAt(repo, ref));
  const findings: SecretFinding[] = [];
  const textCandidates: { path: string; oid: string }[] = [];

  for (const file of tree.files) {
    if (file.mode !== '100644' && file.mode !== '100755') {
      continue;
    }
    if (isSecretFilePath(file.path)) {
      findings.push({
        path: file.path,
        line: null,
        kind: 'secret_file',
        label: secretFileLabel(file.path),
      });
      continue;
    }
    if (isScannableTextPath(file.path)) {
      textCandidates.push({ path: file.path, oid: file.oid });
    }
  }

  let scannedFiles = 0;
  let skippedFiles = 0;
  // Kept by file, so findings come in the tree's order whichever file is read first.
  const found: SecretFinding[][] = textCandidates.map(() => []);
  await store.withBlobReader(repo, (read) =>
    forEachConcurrently(textCandidates, FILES_AT_ONCE, async (candidate, index) => {
      if (now() >= deadline) {
        skippedFiles += 1;
        return;
      }
      try {
        found[index] = scanBytesForSecrets(candidate.path, await read(candidate.oid));
        scannedFiles += 1;
      } catch {
        skippedFiles += 1;
      }
    }),
  );
  findings.push(...found.flat());

  return {
    commit: tree.commit.hash,
    findings,
    complete: skippedFiles === 0,
    skippedFiles,
    scannedFiles,
  };
}

/** Plain-English explanation when the safety scan could not cover every file in the commit. */
export function formatIncompleteScanReason(skippedFiles: number): string {
  if (skippedFiles > 0) {
    return `Could not finish scanning ${skippedFiles === 1 ? '1 file' : `${skippedFiles} files`} for exposed secrets. Try again before publishing.`;
  }
  return 'Could not finish scanning the repository for exposed secrets. Try again before publishing.';
}

/** Plain-English deploy refusal reason when a public project fails the pre-deploy safety scan. */
export function formatSecretBlockReason(findings: readonly SecretFinding[], skippedFiles = 0): string {
  if (findings.length === 0) {
    return `Stopped before publishing: ${formatIncompleteScanReason(skippedFiles)}`;
  }
  const summary = formatSecretFindingsSummary(findings);
  return skippedFiles > 0
    ? `Stopped before publishing: ${summary} (${skippedFiles === 1 ? '1 file' : `${skippedFiles} files`} could not be scanned.)`
    : `Stopped before publishing: ${summary}`;
}
