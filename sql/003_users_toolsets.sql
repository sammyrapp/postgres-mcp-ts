-- Adds per-user toolset grants (which optional tool groups — meals, todos,
-- etc. — a user can see/use, independent of admin/user role). The ADD
-- COLUMN is also run automatically at startup (ensureUsersTable() in
-- src/users.ts) since IF NOT EXISTS makes it safe to rerun.
ALTER TABLE users ADD COLUMN IF NOT EXISTS toolsets TEXT[] NOT NULL DEFAULT '{}';

-- One-time data migration, NOT safe to rerun automatically: grandfather
-- every existing user into 'meals' access, since they already had it
-- implicitly before this column existed. Run this by hand, once, right
-- after the column above is added — never as part of a repeatable
-- bootstrap, or a user who later revokes 'meals' would get it silently
-- re-granted on the next server restart.
UPDATE users SET toolsets = ARRAY['meals'] WHERE toolsets = '{}';
