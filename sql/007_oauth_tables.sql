-- MCP OAuth 2.1 authorization server tables (Google signup flow). Also
-- created automatically at server startup (see ensureOAuthTables in
-- src/oauth.ts) — this file is for reference and for running manually
-- against a database directly.
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id     TEXT PRIMARY KEY,
  client_name   TEXT,
  redirect_uris TEXT[] NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- `code` doubles as the row's key and the authorization code eventually
-- handed back to the MCP client — the row is created at /authorize time
-- (before Google is even involved), then filled in with user_id/resolved
-- once the Google callback completes, then consumed exactly once at /token.
CREATE TABLE IF NOT EXISTS oauth_auth_requests (
  code                  TEXT PRIMARY KEY,
  client_id             TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  redirect_uri          TEXT NOT NULL,
  code_challenge        TEXT NOT NULL,
  code_challenge_method TEXT NOT NULL,
  state                 TEXT,
  google_state          TEXT NOT NULL UNIQUE,
  user_id               INTEGER REFERENCES users(id) ON DELETE CASCADE,
  resolved              BOOLEAN NOT NULL DEFAULT false,
  consumed              BOOLEAN NOT NULL DEFAULT false,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at            TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_hash  TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id   TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL
);
