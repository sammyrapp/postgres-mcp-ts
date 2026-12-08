-- Peter's Pooper Plotter: per-user bowel movement tracking. Also created
-- automatically at server startup (see ensureBowelLogsTable in
-- src/tools/pooper.ts) — this file is for reference and for running
-- manually against a database directly.
CREATE TABLE IF NOT EXISTS bowel_logs (
  id                SERIAL PRIMARY KEY,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  logged_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  bristol_type      INTEGER CHECK (bristol_type BETWEEN 1 AND 7),
  density_scale     INTEGER CHECK (density_scale BETWEEN 1 AND 10),
  pain_scale        INTEGER CHECK (pain_scale BETWEEN 1 AND 10),
  difficulty_scale  INTEGER CHECK (difficulty_scale BETWEEN 1 AND 10),
  viscosity_scale   INTEGER CHECK (viscosity_scale BETWEEN 1 AND 10),
  color             TEXT,
  blood_present     BOOLEAN NOT NULL DEFAULT false,
  volume            TEXT DEFAULT 'medium' CHECK (volume IN ('small', 'medium', 'large')),
  notes             TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS bowel_logs_user_id_logged_at_idx ON bowel_logs (user_id, logged_at);
