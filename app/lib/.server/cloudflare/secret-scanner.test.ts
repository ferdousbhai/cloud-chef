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
      readBlob: async (_repo, oid) => blobs.get(oid) ?? new Uint8Array(),
    };

    const result = await scanRepositoryCommit(store, 'p-demo', 'main');
    expect(result.commit).toBe('a'.repeat(40));
    expect(result.findings).toEqual([
      { path: '.env.local', line: null, kind: 'secret_file', label: 'local environment file' },
      { path: 'src/ai.ts', line: 1, kind: 'secret_value', label: 'Anthropic API key' },
    ]);
  });
});
