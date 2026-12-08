-- Distinguishes a person (account_type = 'human') from a bot/system account
-- (account_type = 'service', e.g. the `scheduler` user that drives the
-- notification cron — see sql/005_users_notifications.sql). Also applied
-- automatically at server/CLI startup (see ensureUsersTable in
-- src/users.ts) — this file is for reference and for running manually
-- against a database directly.
--
-- DEFAULT 'human' grandfathers every pre-existing row in automatically as
-- part of the ADD COLUMN itself, same as sql/006_users_oauth.sql's `status`
-- — no separate hand-run backfill UPDATE needed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS account_type TEXT NOT NULL DEFAULT 'human'
  CHECK (account_type IN ('human', 'service'));
