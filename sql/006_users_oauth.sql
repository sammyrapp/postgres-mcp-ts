-- Google-OAuth signup support. Also applied automatically at server/CLI
-- startup (see ensureUsersTable in src/users.ts) — this file is for
-- reference and for running manually against a database directly.
--
-- status defaults to 'approved', so this ALTER grandfathers every
-- pre-existing (manually-created) row in automatically as part of the ADD
-- COLUMN itself — no separate hand-run backfill UPDATE needed, unlike
-- sql/003_users_toolsets.sql. New Google signups explicitly INSERT
-- 'pending', overriding the default.
ALTER TABLE users ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'approved'
  CHECK (status IN ('pending', 'approved', 'denied'));

ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT UNIQUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_email TEXT;

-- Google-signup-only users have no classic API key.
ALTER TABLE users ALTER COLUMN api_key_hash DROP NOT NULL;
