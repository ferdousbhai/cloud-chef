import type { SecretFinding } from '~/lib/safety';
import { formatSecretFindingsSummary } from '~/lib/safety';

/**
 * High-confidence secret and `.env` file scanner for CloudChef repositories. Runs directly in the account runtime
 * Worker against Cloudflare Artifacts blobs (no container startup required) before publishing and before toggling a
 * private project to public.
 *
 * Security invariant: findings NEVER include the matched secret text — only path, line number, kind, and label.
 */

const MAX_SCANNED_FILES = 200;
const MAX_SCANNED_BYTES = 128 * 1024;
const MAX_FINDINGS = 20;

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
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
  },
  {
    label: 'Anthropic API key',
    pattern: /\bsk-ant-(?:api\d{2}-)?[A-Za-z0-9_-]{20,}\b/,
    ignore: (match) => PLACEHOLDER_HINT.test(match),
  },
  {
    label: 'OpenAI API key',
    pattern: /\bsk-(?:proj-|svcacct-)[A-Za-z0-9_-]{20,}\b|\bsk-[A-Za-z0-9]{48}\b/,
    ignore: (match) => PLACEHOLDER_HINT.test(match),
  },
  {
    label: 'Stripe live secret key',
    pattern: /\b[sr]k_live_[0-9A-Za-z]{24,}\b/,
    ignore: (match) => PLACEHOLDER_HINT.test(match),
  },
  {
    label: 'GitHub token',
    pattern: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/,
    ignore: (match) => PLACEHOLDER_HINT.test(match),
  },
  {
    label: 'AWS access key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/,
    ignore: (match) => match === 'AKIAIOSFODNN7EXAMPLE' || PLACEHOLDER_HINT.test(match),
  },
  {
    label: 'Google API key',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/,
    ignore: (match) => PLACEHOLDER_HINT.test(match),
  },
  {
    label: 'Slack token',
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{15,}\b/,
    ignore: (match) => PLACEHOLDER_HINT.test(match),
  },
  {
    label: 'SendGrid API key',
    pattern: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/,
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

/** Scans a single text file's contents and returns high-confidence secret findings (never echoing the secret value). */
export function scanTextForSecrets(path: string, content: string): SecretFinding[] {
  if (SKIPPED_PATH.test(path)) {
    return [];
  }
  const findings: SecretFinding[] = [];
  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length && findings.length < MAX_FINDINGS; index += 1) {
    const line = lines[index] ?? '';
    if (line.length === 0 || line.length > 4096) {
      continue;
    }
    for (const rule of SECRET_RULES) {
      const match = rule.pattern.exec(line);
      if (!match) {
        continue;
      }
      if (rule.ignore?.(match[0], line)) {
        continue;
      }
      findings.push({
        path,
        line: index + 1,
        kind: 'secret_value',
        label: rule.label,
      });
      break;
    }
  }
  return findings;
}

export type ScannableRepoStore = {
  readTreeAt(
    repo: string,
    ref: string,
  ): Promise<{ commit: { hash: string }; files: { path: string; mode: string; oid: string }[] }>;
  readBlob(repo: string, oid: string): Promise<Uint8Array>;
};

/**
 * Scans a repository commit for committed secret files and hardcoded secret values directly against Artifacts blobs.
 * Bounded in file count and byte size so it completes in a few milliseconds inside a Worker request.
 */
export async function scanRepositoryCommit(
  store: ScannableRepoStore,
  repo: string,
  ref: string,
): Promise<{ commit: string | null; findings: SecretFinding[] }> {
  const tree = await store.readTreeAt(repo, ref);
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
      if (findings.length >= MAX_FINDINGS) {
        return { commit: tree.commit.hash, findings };
      }
      continue;
    }
    if (isScannableTextPath(file.path)) {
      textCandidates.push({ path: file.path, oid: file.oid });
    }
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const batch = textCandidates.slice(0, MAX_SCANNED_FILES);
  for (const candidate of batch) {
    if (findings.length >= MAX_FINDINGS) {
      break;
    }
    const bytes = await store.readBlob(repo, candidate.oid).catch(() => null);
    if (!bytes || bytes.length === 0 || bytes.length > MAX_SCANNED_BYTES || looksBinary(bytes)) {
      continue;
    }
    const found = scanTextForSecrets(candidate.path, decoder.decode(bytes));
    for (const item of found) {
      findings.push(item);
      if (findings.length >= MAX_FINDINGS) {
        break;
      }
    }
  }

  return { commit: tree.commit.hash, findings };
}

/** Plain-English deploy refusal reason when a public project fails the pre-deploy safety scan. */
export function formatSecretBlockReason(findings: readonly SecretFinding[]): string {
  return `Stopped before publishing: ${formatSecretFindingsSummary(findings)}`;
}
