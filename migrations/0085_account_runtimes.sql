-- One thin runtime Worker per connected Cloudflare account (Artifacts + ProjectBuilder + singleton
-- AccountCoordinator DO SQLite, zero user D1 databases), replacing per-user workspace runtimes.
CREATE TABLE account_runtimes (
  connection_id TEXT PRIMARY KEY REFERENCES cloudflare_connections(id) ON DELETE CASCADE,
  connection_generation INTEGER NOT NULL,
  worker_name TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  runtime_version TEXT NOT NULL,
  image_digest TEXT NOT NULL,
  protocol_version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ready')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
