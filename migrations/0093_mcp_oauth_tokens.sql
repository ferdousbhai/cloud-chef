-- Confidential DCR client secret hashes (client_secret_post / client_secret_basic) and rotating OAuth 2.1 refresh
-- tokens linked to command_line_tokens so revoking a connected app in Settings immediately invalidates refresh too.
ALTER TABLE mcp_oauth_clients ADD COLUMN client_secret_hash TEXT;

CREATE TABLE mcp_oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  command_line_token_id TEXT NOT NULL REFERENCES command_line_tokens(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES mcp_oauth_clients(client_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_mcp_oauth_refresh_tokens_expires_at ON mcp_oauth_refresh_tokens(expires_at);
CREATE INDEX idx_mcp_oauth_refresh_tokens_clt ON mcp_oauth_refresh_tokens(command_line_token_id);
