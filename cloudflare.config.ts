import { bindings, defineConfig, exports, triggers } from 'cf/config';

// Deploy tooling injects the environment-specific OAuth client id and commit SHA: scripts/deploy-production.mjs
// sets both in the environment of the build it then ships, so the values reach the Worker as plain-text vars
// without ever being committed. Absent values are left unbound.
const deployVar = (name: 'COMMIT_SHA' | 'CLOUDFLARE_OAUTH_CLIENT_ID') => {
  const value = process.env[name];
  return value ? { [name]: bindings.text(value) } : {};
};

export default defineConfig({
  worker: {
    name: 'cloudchef',
    compatibilityDate: '2026-07-21',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint: 'app/server.ts',
    workersDev: false,
    // No preview URLs: every version of this Worker carries production's D1 and secrets.
    previewUrls: false,
    domains: ['ghostbuild.dev', 'www.ghostbuild.dev', 'cloudchef.build', 'www.cloudchef.build'],
    triggers: [triggers.scheduled({ schedule: '*/15 * * * *' })],
    observability: {
      redactQueryString: true,
      enabled: true,
      logs: { enabled: true, headSamplingRate: 1 },
      traces: { enabled: true, headSamplingRate: 0.05 },
    },
    // Worker source maps are private uploads: vite.config.ts builds them for the Worker environment only, and
    // `cf deploy` uploads the ones listed in the build output.
    env: {
      // Configure production secrets in Cloudflare, not local env files.
      // Deployment credentials are supplied by the CI environment, not as Worker runtime secrets.
      CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY: bindings.secret(),
      CLOUDFLARE_OAUTH_CLIENT_SECRET: bindings.secret(),
      // Sign in with Google, for people without a Cloudflare login. Unset, the option reports itself unavailable.
      GOOGLE_OAUTH_CLIENT_ID: bindings.secret(),
      GOOGLE_OAUTH_CLIENT_SECRET: bindings.secret(),
      // CloudChef's GitHub App, for organization projects kept in GitHub. Unset, they report themselves
      // unavailable. The private key is PKCS#8 (app/lib/.server/github/app-jwt.ts).
      GITHUB_APP_CLIENT_ID: bindings.secret(),
      GITHUB_APP_CLIENT_SECRET: bindings.secret(),
      GITHUB_APP_PRIVATE_KEY: bindings.secret(),
      GITHUB_APP_SLUG: bindings.secret(),
      ...deployVar('COMMIT_SHA'),
      ...deployVar('CLOUDFLARE_OAUTH_CLIENT_ID'),
      // Base domain for hosted user apps (isolated from ghostbuild.dev via __Host- host-only cookies).
      APP_BASE_DOMAIN: bindings.text(process.env.APP_BASE_DOMAIN || 'ghostbuild.dev'),
      // Migrations live in migrations/; scripts/apply-d1-migrations.mjs applies them to this database id.
      DB: bindings.d1({ name: 'cloudchef', id: '04680db0-07a0-468d-9547-e07f5091756c' }),
      // Zero-hop Worker-to-Worker binding to the shared managed platform runtime in the same account.
      PLATFORM_RUNTIME: bindings.worker({ worker: 'cloudchef-account-5d0a747e955a0d42' }),
      ACCOUNT_RUNTIME_PROVISIONING: bindings.workflow({
        name: 'cloudchef-account-runtime-provisioning',
        worker: 'cloudchef',
        exportName: 'AccountRuntimeProvisioningWorkflow',
      }),
      CF_VERSION_METADATA: bindings.versionMetadata(),
      CLOUDFLARE_OAUTH_START_RATE_LIMITER: bindings.rateLimit({ namespace: '1002', simple: { limit: 10, period: 60 } }),
      // First-party funnel beacons (/api/t): generous per-IP cap so real multi-page sessions never drop events.
      CLIENT_TELEMETRY_RATE_LIMITER: bindings.rateLimit({ namespace: '1003', simple: { limit: 120, period: 60 } }),
      SIGN_IN_RATE_LIMITER: bindings.rateLimit({ namespace: '1004', simple: { limit: 10, period: 60 } }),
      // Calls to the runtime routes (/api/cloudflare/runtime-*), keyed by the caller's bearer secret: every
      // runtime's Worker reaches CloudChef from the same Cloudflare egress address, so an IP key would be one
      // shared bucket. app/server.ts.
      RUNTIME_RATE_LIMITER: bindings.rateLimit({ namespace: '1005', simple: { limit: 600, period: 60 } }),
      // Emailed notifications and invites, sent through Cloudflare Email Service.
      SIGN_IN_EMAIL: bindings.sendEmail({
        allowedSenderAddresses: ['noreply@ghostbuild.dev', 'noreply@cloudchef.build'],
      }),
      // Visual project cover screenshots & custom cover images served from /media/covers/<projectId>/<file>.
      SHOWCASE_MEDIA: bindings.r2({ name: 'cloudchef-showcase-media' }),
      // Headless browser rendering for automatic 1280x800 WebP live-app cover screenshots on publish.
      BROWSER: bindings.browser(),
      // Comments and reports rate limiters. Daily limits are counted in D1 (app/lib/cloudflare/data/posts.server.ts).
      SHOWCASE_ACTION_RATE_LIMITER: bindings.rateLimit({ namespace: '1006', simple: { limit: 30, period: 60 } }),
      SHOWCASE_REPORT_RATE_LIMITER: bindings.rateLimit({ namespace: '1007', simple: { limit: 5, period: 60 } }),
      // Remote MCP OAuth registration and token exchange (/oauth/register, /oauth/token): higher per-IP ceiling so
      // shared cloud egress IPs (Gemini, Claude, ChatGPT connectors) do not throttle concurrent user sign-ins.
      MCP_OAUTH_RATE_LIMITER: bindings.rateLimit({ namespace: '1008', simple: { limit: 60, period: 60 } }),
      // Who may decide reports at /reports: comma-separated CloudChef user ids. Changed by a release, never in the
      // dashboard.
      OPERATOR_USER_IDS: bindings.text('4128ec6e-8d8b-4c8a-8f93-ea2973525d00'),
      // Projects a browser tab never builds, whatever is open: comma-separated ids of live client sites, which stay on
      // the build machine until their owner says otherwise.
      BUILD_MACHINE_PROJECT_IDS: bindings.text(
        [
          'c800726e-a360-453d-9155-2da26c2356b8',
          '7372c8cd-f192-479f-b136-4d188a9d0059',
          '49aba8f4-1591-4029-81d0-bc768cf74fde',
          '4622f4f6-0380-4c39-aaad-d2c3a3245715',
        ].join(','),
      ),
    },
    exports: {
      AccountRuntimeProvisioningWorkflow: exports.workflow({
        name: 'cloudchef-account-runtime-provisioning',
      }),
    },
  },
});
