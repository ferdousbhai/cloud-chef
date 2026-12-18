-- Privacy-preserving first-party funnel events (no cookies, no IP or user-agent stored; auto-pruned after 90 days).
CREATE TABLE funnel_events (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  visitor_id TEXT NOT NULL,
  user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  event TEXT NOT NULL,
  path TEXT NOT NULL,
  target TEXT,
  source TEXT,
  campaign TEXT,
  country TEXT,
  device TEXT
);

CREATE INDEX idx_funnel_events_created_at ON funnel_events(created_at);
CREATE INDEX idx_funnel_events_visitor_created ON funnel_events(visitor_id, created_at);
CREATE INDEX idx_funnel_events_event_created ON funnel_events(event, created_at);
