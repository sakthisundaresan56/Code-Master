CREATE TABLE challenges (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  statement TEXT NOT NULL,
  language TEXT NOT NULL,
  time_limit_minutes INTEGER NOT NULL CHECK (time_limit_minutes > 0),
  token_budget INTEGER NOT NULL CHECK (token_budget > 0),
  rubric_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE test_cases (
  id TEXT PRIMARY KEY,
  challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  input_json TEXT NOT NULL,
  expected_json TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('public', 'hidden')),
  weight INTEGER NOT NULL DEFAULT 1 CHECK (weight > 0)
);

CREATE TABLE candidate_sessions (
  id TEXT PRIMARY KEY,
  challenge_id TEXT NOT NULL REFERENCES challenges(id),
  candidate_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'submitted', 'expired')),
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  submitted_at TEXT,
  tokens_used INTEGER NOT NULL DEFAULT 0 CHECK (tokens_used >= 0)
);

CREATE TABLE prompt_turns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES candidate_sessions(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL,
  response TEXT NOT NULL,
  tokens_used INTEGER NOT NULL CHECK (tokens_used >= 0),
  context_turn_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE test_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES candidate_sessions(id) ON DELETE CASCADE,
  phase TEXT NOT NULL CHECK (phase IN ('initial', 'debug')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'passed', 'failed', 'error')),
  results_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE scorecards (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE REFERENCES candidate_sessions(id) ON DELETE CASCADE,
  prompt_quality REAL NOT NULL DEFAULT 0,
  prompt_improvement REAL NOT NULL DEFAULT 0,
  test_cases REAL NOT NULL DEFAULT 0,
  debug_test_cases REAL NOT NULL DEFAULT 0,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE integrity_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES candidate_sessions(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_test_cases_challenge ON test_cases(challenge_id);
CREATE INDEX idx_prompt_turns_session ON prompt_turns(session_id, created_at);
CREATE INDEX idx_test_runs_session ON test_runs(session_id, created_at);
CREATE INDEX idx_integrity_events_session ON integrity_events(session_id, created_at);
