import { describe, expect, it } from 'vitest';
import {
  formatSecretBlockReason,
  isSecretFilePath,
  scanRepositoryCommit,
  scanTextForSecrets,
  type ScannableRepoStore,
} from './secret-scanner';

describe('secret scanner', () => {
  it('flags .env, .dev.vars, and private key files while allowing example templates', () => {
    expect(isSecretFilePath('.env')).toBe(true);
    expect(isSecretFilePath('apps/web/.env.production')).toBe(true);
    expect(isSecretFilePath('.dev.vars')).toBe(true);
    expect(isSecretFilePath('keys/server.pem')).toBe(true);
    expect(isSecretFilePath('id_ed25519')).toBe(true);

    expect(isSecretFilePath('.env.example')).toBe(false);
    expect(isSecretFilePath('.env.sample')).toBe(false);
    expect(isSecretFilePath('.env.template')).toBe(false);
    expect(isSecretFilePath('.dev.vars.example')).toBe(false);
    expect(isSecretFilePath('src/index.ts')).toBe(false);
  });

  it('detects hardcoded provider keys without echoing the secret value', () => {
    const fakeOpenAi = ['sk', 'proj', 'AbCdEfGhIjKlMnOpQrStUvWxYz1234567890'].join('-');
    const fakeStripe = ['sk', 'live', '99aBcDeFgHiJkLmNoPqRsTuVwXyZ'].join('_');
    const source = `const a = "${fakeOpenAi}";\nconst b = "hello";\nconst c = "${fakeStripe}";\n`;

    const findings = scanTextForSecrets('src/config.ts', source);
    expect(findings).toEqual([
      { path: 'src/config.ts', line: 1, kind: 'secret_value', label: 'OpenAI API key' },
      { path: 'src/config.ts', line: 3, kind: 'secret_value', label: 'Stripe live secret key' },
    ]);

    const reason = formatSecretBlockReason(findings);
    expect(reason).toContain('OpenAI API key');
    expect(reason).toContain('src/config.ts (line 1)');
    expect(reason).not.toContain(fakeOpenAi);
    expect(reason).not.toContain(fakeStripe);
  });

  it('ignores docs placeholders, lockfiles, and binary blobs', async () => {
    const fakeAnthropic = ['sk-ant-api03', 'AbCdEfGhIjKlMnOpQrStUvWxYz1234567890'].join('-');
    const blobs = new Map<string, Uint8Array>([
      [
        'oid-example',
        new TextEncoder().encode(
          'AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\nOPENAI=sk-proj-your_key_placeholder_1234567890',
        ),
      ],
      ['oid-lock', new TextEncoder().encode(fakeAnthropic)],
      ['oid-bin', new Uint8Array([0, 1, 2, ...new TextEncoder().encode(fakeAnthropic)])],
      ['oid-real', new TextEncoder().encode(`export const KEY = "${fakeAnthropic}";`)],
    ]);
    const store: ScannableRepoStore = {
      readTreeAt: async () => ({
        commit: { hash: 'a'.repeat(40) },
        files: [
          { path: 'README.md', mode: '100644', oid: 'oid-example' },
          { path: 'pnpm-lock.yaml', mode: '100644', oid: 'oid-lock' },
          { path: 'public/icon.png', mode: '100644', oid: 'oid-bin' },
          { path: 'src/ai.ts', mode: '100644', oid: 'oid-real' },
          { path: '.env.local', mode: '100644', oid: 'oid-env' },
        ],
      }),
      withBlobReader: (_repo, operation) => operation(async (oid) => blobs.get(oid) ?? new Uint8Array()),
    };

    const result = await scanRepositoryCommit(store, 'p-demo', 'main');
    expect(result.commit).toBe('a'.repeat(40));
    expect(result.complete).toBe(true);
    expect(result.skippedFiles).toBe(0);
    expect(result.findings).toEqual([
      { path: '.env.local', line: null, kind: 'secret_file', label: 'local environment file' },
      { path: 'src/ai.ts', line: 1, kind: 'secret_value', label: 'Anthropic API key' },
    ]);
  });

  it('scans >200 files, files >128 KB, lines >4,096 chars, and returns >20 findings without silent truncation', async () => {
    const fakeOpenAi = ['sk', 'proj', 'AbCdEfGhIjKlMnOpQrStUvWxYz1234567890'].join('-');
    const fakeStripe = ['sk', 'live', '99aBcDeFgHiJkLmNoPqRsTuVwXyZ'].join('_');
    const encoder = new TextEncoder();
    const blobs = new Map<string, Uint8Array>();
    const files: { path: string; mode: string; oid: string }[] = [];

    // 215 benign text files + 25 files with secrets after file #200, plus a >128 KB file and a >4,096-char single line.
    for (let i = 0; i < 210; i += 1) {
      const oid = `oid-clean-${i}`;
      blobs.set(oid, encoder.encode(`export const n = ${i};\n`));
      files.push({ path: `src/clean/file-${String(i).padStart(3, '0')}.ts`, mode: '100644', oid });
    }
    for (let i = 0; i < 25; i += 1) {
      const oid = `oid-leak-${i}`;
      blobs.set(oid, encoder.encode(`export const k = "${fakeOpenAi}";\n`));
      files.push({ path: `src/leaks/file-${String(i).padStart(2, '0')}.ts`, mode: '100644', oid });
    }
    // Single-line JSON > 4,096 chars with a placeholder BEFORE a real key.
    const longSingleLine = `{"pad":"${'x'.repeat(6_000)}","example":"sk-proj-your_key_placeholder_1234567890","real":"${fakeStripe}"}`;
    blobs.set('oid-long-line', encoder.encode(longSingleLine));
    files.push({ path: 'src/config.json', mode: '100644', oid: 'oid-long-line' });

    // Text file > 128 KB (spans streaming chunk boundaries) with a secret on line 4001.
    const largeLines = `${'const padding = "0123456789abcdef0123456789abcdef";\n'.repeat(4_000)}const secret = "${fakeStripe}";\n`;
    expect(largeLines.length).toBeGreaterThan(128 * 1024);
    blobs.set('oid-large', encoder.encode(largeLines));
    files.push({ path: 'src/large-bundle.ts', mode: '100644', oid: 'oid-large' });

    const store: ScannableRepoStore = {
      readTreeAt: async () => ({ commit: { hash: 'b'.repeat(40) }, files }),
      withBlobReader: (_repo, operation) => operation(async (oid) => blobs.get(oid) ?? new Uint8Array()),
    };

    const result = await scanRepositoryCommit(store, 'p-big', 'main');
    expect(result.complete).toBe(true);
    expect(result.skippedFiles).toBe(0);
    expect(result.scannedFiles).toBe(files.length);
    expect(result.findings).toHaveLength(27);
    expect(result.findings).toContainEqual({
      path: 'src/config.json',
      line: 1,
      kind: 'secret_value',
      label: 'Stripe live secret key',
    });
    expect(result.findings).toContainEqual({
      path: 'src/large-bundle.ts',
      line: 4_001,
      kind: 'secret_value',
      label: 'Stripe live secret key',
    });
  });

  it('fails closed with explicit skippedFiles when blobs cannot be read or execution budget expires', async () => {
    const store: ScannableRepoStore = {
      readTreeAt: async () => ({
        commit: { hash: 'c'.repeat(40) },
        files: [
          { path: 'src/a.ts', mode: '100644', oid: 'oid-a' },
          { path: 'src/b.ts', mode: '100644', oid: 'oid-b' },
          { path: 'src/c.ts', mode: '100644', oid: 'oid-c' },
        ],
      }),
      withBlobReader: (_repo, operation) =>
        operation(async (oid) => {
          if (oid === 'oid-b') {
            throw new Error('storage read failed');
          }
          return new TextEncoder().encode('export const ok = true;\n');
        }),
    };

    const unreadable = await scanRepositoryCommit(store, 'p-err', 'main');
    expect(unreadable.complete).toBe(false);
    expect(unreadable.skippedFiles).toBe(1);
    expect(unreadable.scannedFiles).toBe(2);

    let tick = 1_000;
    const timedOut = await scanRepositoryCommit(store, 'p-err', 'main', {
      budgetMs: 5,
      now: () => {
        const current = tick;
        tick += 10;
        return current;
      },
    });
    expect(timedOut.complete).toBe(false);
    expect(timedOut.skippedFiles).toBe(3);
    expect(timedOut.scannedFiles).toBe(0);
  });

  it('reads files side by side, so a project of hundreds of files is scanned within the budget', async () => {
    const files = Array.from({ length: 300 }, (_, index) => ({
      path: `src/file-${index}.ts`,
      mode: '100644',
      oid: `oid-${index}`,
    }));
    let reading = 0;
    let most = 0;
    const store: ScannableRepoStore = {
      readTreeAt: async () => {
        throw new Error('The tree was given.');
      },
      withBlobReader: (_repo, operation) =>
        operation(async () => {
          reading += 1;
          most = Math.max(most, reading);
          await new Promise((resolve) => setTimeout(resolve, 5));
          reading -= 1;
          return new TextEncoder().encode('export const ok = true;\n');
        }),
    };

    const result = await scanRepositoryCommit(store, 'p-many', 'main', {
      budgetMs: 1_000,
      tree: { commit: { hash: 'd'.repeat(40) }, files },
    });
    expect(result).toMatchObject({ complete: true, scannedFiles: 300, skippedFiles: 0 });
    expect(most).toBe(24);
  });
});
