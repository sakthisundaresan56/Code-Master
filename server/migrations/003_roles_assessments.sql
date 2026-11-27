ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'candidate'
  CHECK (role IN ('admin', 'candidate'));
ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1
  CHECK (is_active IN (0, 1));

ALTER TABLE challenges ADD COLUMN difficulty TEXT NOT NULL DEFAULT 'beginner'
  CHECK (difficulty IN ('beginner', 'intermediate', 'advanced'));
ALTER TABLE challenges ADD COLUMN languages_json TEXT NOT NULL DEFAULT '["javascript"]';
ALTER TABLE challenges ADD COLUMN status TEXT NOT NULL DEFAULT 'published'
  CHECK (status IN ('draft', 'published', 'closed'));
ALTER TABLE challenges ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';

ALTER TABLE candidate_sessions ADD COLUMN code TEXT NOT NULL DEFAULT '';
ALTER TABLE candidate_sessions ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
ALTER TABLE candidate_sessions ADD COLUMN bug_injected INTEGER NOT NULL DEFAULT 0
  CHECK (bug_injected IN (0, 1));
ALTER TABLE candidate_sessions ADD COLUMN debug_attempts INTEGER NOT NULL DEFAULT 0
  CHECK (debug_attempts >= 0);

ALTER TABLE scorecards ADD COLUMN admin_feedback TEXT NOT NULL DEFAULT '';

CREATE TABLE challenge_assignments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  assigned_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, challenge_id)
);

CREATE TABLE code_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES candidate_sessions(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  revision_type TEXT NOT NULL DEFAULT 'autosave'
    CHECK (revision_type IN ('autosave', 'submission', 'bug_injection', 'debug')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_users_role_active ON users(role, is_active);
CREATE INDEX idx_assignments_user ON challenge_assignments(user_id);
CREATE INDEX idx_candidate_sessions_user_status ON candidate_sessions(user_id, status);
CREATE INDEX idx_code_revisions_session ON code_revisions(session_id, created_at);
