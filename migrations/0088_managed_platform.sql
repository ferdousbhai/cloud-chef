-- Platform-managed hosting: decouple user projects from per-user Cloudflare accounts.
-- Every user's personal space runs on CloudChef's internal managed hosting infrastructure
-- (starting with our Cloudflare platform runtime; additional backends like GCP Cloud Run plug in
-- behind the same HostingProvider contract).
CREATE TABLE platform_hosting_backends (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('cloudflare', 'gcp')),
  account_id TEXT NOT NULL,
  host_connection_id TEXT REFERENCES cloudflare_connections(id) ON DELETE SET NULL,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_platform_hosting_default
ON platform_hosting_backends(is_default) WHERE is_default = 1;

-- Track which internal hosting backend serves each project (defaults to 'cloudflare').
ALTER TABLE org_projects ADD COLUMN hosting_provider TEXT NOT NULL DEFAULT 'cloudflare';

-- Enforce global uniqueness on deployed Worker/service names across all tenants on managed hosting.
CREATE UNIQUE INDEX idx_org_projects_deploy_worker_global
ON org_projects(deploy_worker_name) WHERE deploy_worker_name IS NOT NULL;

-- Seed the default Cloudflare platform backend from the existing active operator runtime, if present.
INSERT INTO platform_hosting_backends (id, provider, account_id, host_connection_id, is_default, created_at, updated_at)
SELECT
  'cloudflare-default',
  'cloudflare',
  connections.account_id,
  connections.id,
  1,
  unixepoch() * 1000,
  unixepoch() * 1000
FROM account_runtimes AS runtimes
JOIN cloudflare_connections AS connections ON connections.id = runtimes.connection_id
WHERE connections.status = 'active' AND runtimes.status = 'ready'
ORDER BY runtimes.updated_at DESC
LIMIT 1;
