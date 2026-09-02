-- Per-user calorie/macro tracking. Also created automatically at server
-- startup (see ensureMealLogsTable in src/tools/meals.ts) — this file is
-- for reference and for running manually against a database directly.
CREATE TABLE IF NOT EXISTS meal_logs (
  id            SERIAL PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  meal_type     TEXT NOT NULL DEFAULT 'misc'
                CHECK (meal_type IN ('breakfast', 'lunch', 'dinner', 'snack', 'drink', 'misc')),
  description   TEXT NOT NULL,
  notes         TEXT,
  calories      INTEGER NOT NULL CHECK (calories >= 0),
  protein_g     NUMERIC(6, 1) CHECK (protein_g >= 0),
  carbs_g       NUMERIC(6, 1) CHECK (carbs_g >= 0),
  fat_g         NUMERIC(6, 1) CHECK (fat_g >= 0),
  logged_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS meal_logs_user_id_logged_at_idx ON meal_logs (user_id, logged_at);
