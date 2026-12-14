-- Widen hosting_subscriptions.plan CHECK to include 'scale' ($50/mo) and add hosting_usage_snapshots for daily
-- Cloudflare usage checks and 80% warning email deduplication.
--
-- SQLite cannot alter a CHECK constraint in place, so hosting_subscriptions is rebuilt with every row copied in
-- order; nothing references hosting_subscriptions.
CREATE TABLE hosting_subscriptions_next (
  user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  stripe_customer_id TEXT UNIQUE,
  stripe_subscription_id TEXT UNIQUE,
  plan TEXT NOT NULL CHECK (plan IN ('starter', 'pro', 'scale')),
  status TEXT NOT NULL CHECK (status IN ('active', 'trialing', 'past_due', 'canceled', 'incomplete')),
  current_period_end INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT INTO hosting_subscriptions_next (
  user_id, stripe_customer_id, stripe_subscription_id, plan, status,
  current_period_end, cancel_at_period_end, created_at, updated_at
)
SELECT
  user_id, stripe_customer_id, stripe_subscription_id, plan, status,
  current_period_end, cancel_at_period_end, created_at, updated_at
FROM hosting_subscriptions
ORDER BY rowid;

DROP INDEX idx_hosting_subscriptions_status;
DROP TABLE hosting_subscriptions;
ALTER TABLE hosting_subscriptions_next RENAME TO hosting_subscriptions;
CREATE INDEX idx_hosting_subscriptions_status ON hosting_subscriptions(status);

CREATE TABLE hosting_usage_snapshots (
  user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  requests_30d INTEGER NOT NULL DEFAULT 0,
  storage_bytes INTEGER NOT NULL DEFAULT 0,
  measured_at INTEGER NOT NULL,
  last_warning_at INTEGER,
  last_warning_tier TEXT
);
