ALTER TABLE challenges ADD COLUMN bug_injection_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE candidate_sessions ADD COLUMN baseline_code TEXT NOT NULL DEFAULT '';
ALTER TABLE candidate_sessions ADD COLUMN initial_passed INTEGER NOT NULL DEFAULT 0
  CHECK (initial_passed IN (0, 1));

UPDATE challenges SET updated_at = datetime('now') WHERE updated_at = '';
UPDATE candidate_sessions SET updated_at = datetime('now') WHERE updated_at = '';
