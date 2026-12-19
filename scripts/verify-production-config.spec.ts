import { existsSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  findWorkerObservabilityErrors,
  findWorkerOAuthStartRateLimitErrors,
  findWorkerGcScheduleErrors,
  findWorkerRoutingErrors,
  findWorkerRuntimeSecretErrors,
  findWorkerServiceBindingErrors,
  findWorkerVariableSourceErrors,
  verifyProductionConfig,
} from './verify-production-config.mjs';
import { findBuildApprovalErrors, findMissingProvisionScriptPatternErrors } from './lib/project-policy.mjs';

describe('findWorkerRoutingErrors', () => {
  it('accepts the production custom domain with workers.dev disabled', () => {
    expect(
      findWorkerRoutingErrors(
        {
          workers_dev: false,
          routes: [
            { pattern: 'cloudchef.build', custom_domain: true },
            { pattern: 'www.cloudchef.build', custom_domain: true },
          ],
        },
        'wrangler.jsonc',
        ['cloudchef.build', 'www.cloudchef.build'],
      ),
    ).toEqual([]);
  });

  it('rejects a missing custom domain and public workers.dev endpoint', () => {
    expect(findWorkerRoutingErrors({}, 'wrangler.jsonc', ['cloudchef.build', 'www.cloudchef.build'])).toEqual([
      'wrangler.jsonc workers_dev must be false so production is served only from the custom domain.',
      'wrangler.jsonc must configure "cloudchef.build" as a custom domain.',
      'wrangler.jsonc must configure "www.cloudchef.build" as a custom domain.',
    ]);
  });
});

describe('findWorkerVariableSourceErrors', () => {
  it('keeps deploy-provided variables out of checked-in Wrangler state', () => {
    expect(findWorkerVariableSourceErrors({ vars: { STATIC_VALUE: 'ok' } }, 'wrangler.jsonc')).toEqual([]);
    expect(
      findWorkerVariableSourceErrors(
        { keep_vars: true, vars: { CLOUDFLARE_OAUTH_CLIENT_ID: 'dashboard-dependent' } },
        'wrangler.jsonc',
      ),
    ).toEqual([
      'wrangler.jsonc must omit keep_vars so checked-in config and deploy arguments remain the source of truth.',
      'wrangler.jsonc must not commit CLOUDFLARE_OAUTH_CLIENT_ID; inject it from the deploy environment.',
    ]);
  });
});

describe('findWorkerGcScheduleErrors', () => {
  it('requires the bounded authentication-metadata retention cron', () => {
    expect(findWorkerGcScheduleErrors({ triggers: { crons: ['*/15 * * * *'] } }, 'wrangler.jsonc')).toEqual([]);
    expect(findWorkerGcScheduleErrors({}, 'wrangler.jsonc')).toEqual([
      'wrangler.jsonc must schedule bounded authentication-metadata retention every 15 minutes.',
    ]);
  });
});

describe('findWorkerServiceBindingErrors', () => {
  it('rejects binding an account runtime Worker as a Service Binding', () => {
    expect(findWorkerServiceBindingErrors({}, 'cloudflare.config.ts')).toEqual([]);
    expect(
      findWorkerServiceBindingErrors(
        { services: [{ binding: 'PLATFORM_RUNTIME', service: 'cloudchef-account-5d0a747e955a0d42' }] },
        'cloudflare.config.ts',
      ),
    ).toEqual([
      'cloudflare.config.ts must not bind account runtime "cloudchef-account-5d0a747e955a0d42" as a Service Binding: account runtimes call back to the control plane\'s custom domain over HTTPS, which Cloudflare blocks inside a Service Binding from the same zone.',
    ]);
  });
});

describe('findWorkerOAuthStartRateLimitErrors', () => {
  it('requires a dedicated 10-per-minute namespace', () => {
    expect(
      findWorkerOAuthStartRateLimitErrors(
        {
          ratelimits: [
            {
              name: 'CLOUDFLARE_OAUTH_START_RATE_LIMITER',
              namespace_id: '1002',
              simple: { limit: 10, period: 60 },
            },
          ],
        },
        'wrangler.jsonc',
      ),
    ).toEqual([]);
    expect(findWorkerOAuthStartRateLimitErrors({}, 'wrangler.jsonc')).toEqual([
      'wrangler.jsonc must bind CLOUDFLARE_OAUTH_START_RATE_LIMITER.',
    ]);
    expect(
      findWorkerOAuthStartRateLimitErrors(
        {
          ratelimits: [
            {
              name: 'CLOUDFLARE_OAUTH_START_RATE_LIMITER',
              namespace_id: '1001',
              simple: { limit: 30, period: 10 },
            },
          ],
        },
        'wrangler.jsonc',
      ),
    ).toEqual([
      'wrangler.jsonc OAuth-start rate-limit namespace_id must be "1002"; found "1001".',
      'wrangler.jsonc OAuth-start rate-limit simple.limit must be 10; found 30.',
      'wrangler.jsonc OAuth-start rate-limit simple.period must be 60; found 10.',
    ]);
  });
});

describe('production config workflow verification helpers', () => {
  let configErrors: string[] = [];
  beforeAll(async () => {
    configErrors = await verifyProductionConfig();
  });

  it('rejects unreviewed dependency build scripts', () => {
    const workspace = `
trustLockfile: true
strictDepBuilds: true
allowBuilds:
  core-js-pure: true
  esbuild: true
  sharp: true
  workerd: true
  unexpected-installer: true
dangerouslyAllowAllBuilds: true
`;

    expect(findBuildApprovalErrors(workspace, 'pnpm-workspace.yaml')).toContain(
      'pnpm-workspace.yaml allowBuilds must not approve unexpected package unexpected-installer.',
    );
    expect(findBuildApprovalErrors(workspace, 'pnpm-workspace.yaml')).toContain(
      'pnpm-workspace.yaml must not define dangerouslyAllowAllBuilds.',
    );
    expect(findBuildApprovalErrors(workspace, 'pnpm-workspace.yaml')).toEqual(
      expect.arrayContaining(['pnpm-workspace.yaml must not define trustLockfile.']),
    );
  });

  it.each([
    '"trustLockfile": true',
    '"dangerouslyAllow\\u0041llBuilds": true',
    '"trustLock\\u0066ile": true',
    'strictDepBuilds: true\nstrictDepBuilds: false',
  ])('rejects ambiguous or quoted dependency policy: %s', (weakening) => {
    const workspace = `
strictDepBuilds: true
allowBuilds:
  core-js-pure: true
  esbuild: true
  sharp: true
  workerd: true
${weakening}
`;

    expect(findBuildApprovalErrors(workspace, 'pnpm-workspace.yaml')).not.toEqual([]);
  });

  it('rejects workspace policy text larger than 64 KiB before parsing', () => {
    expect(findBuildApprovalErrors('x'.repeat(64 * 1024 + 1), 'pnpm-workspace.yaml')).toEqual([
      'pnpm-workspace.yaml must not exceed 65536 UTF-8 bytes.',
    ]);
  });

  it('accepts different safe in-tree workspace package shapes', () => {
    expect(
      findBuildApprovalErrors(
        workspacePolicyFixture(['cloudchef-agent', 'template', 'packages/*', '!packages/legacy/**']),
        'pnpm-workspace.yaml',
      ),
    ).toEqual([]);
    expect(findBuildApprovalErrors(workspacePolicyFixture(['.']), 'template/pnpm-workspace.yaml')).toEqual([]);
  });

  it('allows only the reviewed transitive vulnerability overrides', () => {
    const reviewed = `${workspacePolicyFixture(['cloudchef-agent', 'template'])}
overrides:
  'brace-expansion@<1.1.21': '1.1.21'
  'brace-expansion@>=2.0.0 <2.1.7': '2.1.7'
  'brace-expansion@>=4.0.0 <5.0.12': '5.0.12'
  'minimatch@>=10.0.0 <11.0.1': '11.0.3'
  '@hono/node-server@<2.1.8': '2.1.8'
  'browserslist@<=4.28.6': '4.28.8'
  'fast-uri@>=3.0.0 <3.1.9': '3.1.9'
  'fast-xml-parser@>=5.0.0 <5.12.1': '5.12.1'
  'hono@<4.13.18': '4.13.18'
  'ip-address@<=10.7.3': '10.7.4'
  'js-yaml@>=4.0.0 <4.3.2': '4.3.2'
  'nanoid@<3.3.18': '3.3.18'
  'postcss@<=8.5.22': '8.5.25'
  'qs@<6.16.1': '6.16.1'
  'postcss-selector-parser@<7.1.6': '7.1.6'
  'proxy-addr@>=1.1.0 <2.0.8': '2.0.8'
  'source-map-js@>=1.0.0 <1.2.2': '1.2.2'
  'smol-toml@<1.8.1': '1.9.1'
  'sharp@<0.35.5': '0.35.5'
  'undici@>=7.0.0 <7.30.1': '7.30.1'
  'zod@>=4.0.0 <4.6.6': '4.6.7'
  'body-parser@>=2.0.0 <2.4.0': '2.4.0'
`;
    expect(findBuildApprovalErrors(reviewed, 'pnpm-workspace.yaml')).toEqual([]);

    const unreviewed = `${workspacePolicyFixture(['cloudchef-agent', 'template'])}
overrides:
  'brace-expansion@<1.1.21': '1.1.20'
  'malicious-package@*': 'file:../outside'
`;
    expect(findBuildApprovalErrors(unreviewed, 'pnpm-workspace.yaml')).toEqual(
      expect.arrayContaining([
        'pnpm-workspace.yaml overrides must not change unreviewed dependency brace-expansion@<1.1.21.',
        'pnpm-workspace.yaml overrides must not change unreviewed dependency malicious-package@*.',
        'pnpm-workspace.yaml overrides must pin brace-expansion@<1.1.21 to 1.1.21.',
        'pnpm-workspace.yaml overrides must pin brace-expansion@>=2.0.0 <2.1.7 to 2.1.7.',
        'pnpm-workspace.yaml overrides must pin brace-expansion@>=4.0.0 <5.0.12 to 5.0.12.',
        'pnpm-workspace.yaml overrides must pin @hono/node-server@<2.1.8 to 2.1.8.',
        'pnpm-workspace.yaml overrides must pin browserslist@<=4.28.6 to 4.28.8.',
        'pnpm-workspace.yaml overrides must pin fast-uri@>=3.0.0 <3.1.9 to 3.1.9.',
        'pnpm-workspace.yaml overrides must pin fast-xml-parser@>=5.0.0 <5.12.1 to 5.12.1.',
        'pnpm-workspace.yaml overrides must pin hono@<4.13.18 to 4.13.18.',
        'pnpm-workspace.yaml overrides must pin ip-address@<=10.7.3 to 10.7.4.',
        'pnpm-workspace.yaml overrides must pin js-yaml@>=4.0.0 <4.3.2 to 4.3.2.',
        'pnpm-workspace.yaml overrides must pin nanoid@<3.3.18 to 3.3.18.',
        'pnpm-workspace.yaml overrides must pin postcss@<=8.5.22 to 8.5.25.',
        'pnpm-workspace.yaml overrides must pin qs@<6.16.1 to 6.16.1.',
        'pnpm-workspace.yaml overrides must pin smol-toml@<1.8.1 to 1.9.1.',
        'pnpm-workspace.yaml overrides must pin sharp@<0.35.5 to 0.35.5.',
        'pnpm-workspace.yaml overrides must pin undici@>=7.0.0 <7.30.1 to 7.30.1.',
        'pnpm-workspace.yaml overrides must pin zod@>=4.0.0 <4.6.6 to 4.6.7.',
        'pnpm-workspace.yaml overrides must pin body-parser@>=2.0.0 <2.4.0 to 2.4.0.',
      ]),
    );
  });

  it.each([
    '../outside',
    'packages/../../outside',
    '/tmp/package',
    'https://example.com/package',
    'file:../outside',
    'C:\\outside',
    '\\\\server\\share',
    '~/.cache/package',
    '{..,packages}/*',
    '@(../outside|packages)',
    'packages//nested',
    ' packages/*',
    'packages/* ',
  ])('rejects unsafe workspace package path or glob: %s', (workspacePackage) => {
    expect(findBuildApprovalErrors(workspacePolicyFixture([workspacePackage]), 'pnpm-workspace.yaml')).toContain(
      `pnpm-workspace.yaml packages must contain only safe in-tree relative paths or globs; found ${JSON.stringify(workspacePackage)}.`,
    );
  });

  it('requires a non-empty package list and the workspace-root installation guard', () => {
    expect(findBuildApprovalErrors(workspacePolicyFixture([], false), 'pnpm-workspace.yaml')).toEqual(
      expect.arrayContaining([
        'pnpm-workspace.yaml packages must be a non-empty sequence.',
        'pnpm-workspace.yaml must enable ignoreWorkspaceRootCheck.',
      ]),
    );
  });

  it('keeps GitHub deployment Actions disabled', () => {
    expect(existsSync('.github/workflows')).toBe(false);
    expect(existsSync('.github/actions/setup-and-build/action.yaml')).toBe(false);
  });

  it('allows required secret names but rejects values and unknown shapes', () => {
    expect(
      findWorkerRuntimeSecretErrors(
        { secrets: { required: ['API_KEY', 'SIGNING_KEY'] } },
        'template/wrangler.jsonc',
        'configure values outside source control',
      ),
    ).toEqual([]);

    expect(
      findWorkerRuntimeSecretErrors(
        { secrets: [{ name: 'API_KEY' }] },
        'template/wrangler.jsonc',
        'generated apps should configure runtime values as Cloudflare bindings',
      ),
    ).toEqual([
      'template/wrangler.jsonc secrets may declare only unique, non-empty names in secrets.required; generated apps should configure runtime values as Cloudflare bindings.',
    ]);

    expect(
      findWorkerRuntimeSecretErrors(
        { secrets: { required: ['API_KEY'], API_KEY: 'secret-value' } },
        'wrangler.jsonc',
        'configure values outside source control',
      ),
    ).toEqual([
      'wrangler.jsonc secrets may declare only unique, non-empty names in secrets.required; configure values outside source control.',
    ]);

    expect(
      findWorkerRuntimeSecretErrors({}, 'wrangler.jsonc', 'configure runtime values as Cloudflare bindings'),
    ).toEqual([]);
  });

  it('requires explicit Worker logs and traces sampling', () => {
    expect(
      findWorkerObservabilityErrors(
        {
          observability: {
            enabled: true,
            logs: { enabled: true, head_sampling_rate: 1 },
            traces: { enabled: true, head_sampling_rate: 0.05 },
          },
        },
        'wrangler.jsonc',
      ),
    ).toEqual([]);

    expect(findWorkerObservabilityErrors({ observability: { enabled: true } }, 'wrangler.jsonc')).toEqual([
      'wrangler.jsonc observability.logs.enabled must be true; found undefined.',
      'wrangler.jsonc observability.logs.head_sampling_rate must be 1; found undefined.',
      'wrangler.jsonc observability.traces.enabled must be true; found undefined.',
      'wrangler.jsonc observability.traces.head_sampling_rate must be 0.05; found undefined.',
    ]);
  });

  it('requires production provisioning scripts to perform required Cloudflare setup without local secret gates', () => {
    expect(
      findMissingProvisionScriptPatternErrors('pnpm wrangler r2 bucket list', 'scripts/provision.mjs', [
        { pattern: /wrangler d1 list/, description: 'list Cloudflare D1 databases' },
      ]),
    ).toEqual(['scripts/provision.mjs must list Cloudflare D1 databases.']);

    expect(
      findMissingProvisionScriptPatternErrors('pnpm wrangler d1 list', 'scripts/provision.mjs', [
        { pattern: /wrangler d1 list/, description: 'list Cloudflare D1 databases' },
      ]),
    ).toEqual([]);
  });

  it('uses explicit deploy inputs instead of dashboard-preserved variables', () => {
    expect(configErrors).not.toContain(
      'cloudflare.config.ts must omit keep_vars so checked-in config and deploy arguments remain the source of truth.',
    );
    expect(configErrors).not.toContain(
      'cloudflare.config.ts must not commit CLOUDFLARE_OAUTH_CLIENT_ID; inject it from the deploy environment.',
    );
  });

  it('passes against the committed configuration', () => {
    expect(configErrors).toEqual([]);
  });
});

function workspacePolicyFixture(packages: string[], ignoreWorkspaceRootCheck = true): string {
  return `
packages:
${packages.map((workspacePackage) => `  - ${JSON.stringify(workspacePackage)}`).join('\n')}
ignoreWorkspaceRootCheck: ${ignoreWorkspaceRootCheck}
strictDepBuilds: true
blockExoticSubdeps: true
allowBuilds:
  core-js-pure: true
  esbuild: true
  sharp: true
  workerd: true
`;
}
