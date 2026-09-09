-- Personal task/todo tracking. Also created automatically at server
-- startup (see ensureTasksTable in src/tools/tasks.ts) — this file is for
-- reference and for running manually against a database directly.
CREATE TABLE IF NOT EXISTS tasks (
  id                  SERIAL PRIMARY KEY,
  user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  description         TEXT,
  notes               TEXT,
  category            TEXT NOT NULL DEFAULT 'misc'
                      CHECK (category IN ('home', 'car', 'health', 'finance', 'personal', 'work', 'misc')),
  subcategory         TEXT,
  due_date            DATE,
  recurrence_interval INTERVAL,
  completed           BOOLEAN NOT NULL DEFAULT false,
  completed_at        TIMESTAMPTZ,  -- when the CURRENT completed state began; null once not completed
  last_completed_at   TIMESTAMPTZ,  -- most recent completion ever, never cleared by rollover/un-completing
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS tasks_user_id_due_date_idx ON tasks (user_id, due_date);
