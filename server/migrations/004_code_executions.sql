CREATE TABLE code_executions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES candidate_sessions(id) ON DELETE CASCADE,
  language TEXT NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('compile', 'runtime')),
  stdin TEXT NOT NULL DEFAULT '',
  stdout TEXT NOT NULL DEFAULT '',
  stderr TEXT NOT NULL DEFAULT '',
  exit_code INTEGER,
  timed_out INTEGER NOT NULL DEFAULT 0 CHECK (timed_out IN (0, 1)),
  output_truncated INTEGER NOT NULL DEFAULT 0 CHECK (output_truncated IN (0, 1)),
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_code_executions_session ON code_executions(session_id, created_at);
