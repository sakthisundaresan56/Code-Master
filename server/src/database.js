import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const serverDirectory = dirname(fileURLToPath(import.meta.url));
const projectDirectory = resolve(serverDirectory, "../..");
const databasePath = resolve(process.env.DATABASE_PATH ?? join(projectDirectory, "data", "assessment.sqlite"));
mkdirSync(dirname(databasePath), { recursive: true });

export const db = new DatabaseSync(databasePath);
db.exec("PRAGMA foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

const appliedMigrations = new Set(
  db.prepare("SELECT name FROM schema_migrations").all().map((row) => row.name),
);
const migrationDirectory = join(serverDirectory, "../migrations");
const migrationFiles = readdirSync(migrationDirectory)
  .filter((file) => file.endsWith(".sql"))
  .sort();

for (const file of migrationFiles) {
  if (appliedMigrations.has(file)) continue;
  const sql = readFileSync(join(migrationDirectory, file), "utf8");
  db.exec("BEGIN");
  try {
    db.exec(sql);
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(file);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const challengeCount = db.prepare("SELECT COUNT(*) AS count FROM challenges").get().count;
if (challengeCount === 0) {
  const insertChallenge = db.prepare(`
    INSERT INTO challenges (id, title, statement, language, time_limit_minutes, token_budget, rubric_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertTest = db.prepare(`
    INSERT INTO test_cases (id, challenge_id, name, input_json, expected_json, visibility, weight)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const challengeId = "sum-even-numbers";

  db.exec("BEGIN");
  try {
    insertChallenge.run(
      challengeId,
      "Sum of Even Numbers",
      "Write a function that returns the sum of all even integers in an array.",
      "javascript",
      35,
      6000,
      JSON.stringify({
        promptQuality: 40,
        promptImprovement: 10,
        testCases: 30,
        debugTestCases: 20,
      }),
    );
    [
      ["basic-even-values", "Basic even values", [1, 2, 3, 4], 6, "public", 2],
      ["empty-array", "Empty array", [], 0, "public", 1],
      ["negative-values", "Negative values", [-4, -3, 0, 7], -4, "hidden", 2],
      ["no-even-values", "No even values", [1, 3, 5], 0, "hidden", 1],
    ].forEach(([id, name, input, expected, visibility, weight]) => {
      insertTest.run(
        id,
        challengeId,
        name,
        JSON.stringify(input),
        JSON.stringify(expected),
        visibility,
        weight,
      );
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

db.prepare(`
  UPDATE challenges SET bug_injection_json = ?
  WHERE id = 'sum-even-numbers' AND bug_injection_json = '{}'
`).run(JSON.stringify({
  find: "number % 2 === 0",
  replace: "number % 2 !== 0",
  description: "The even-number check has been inverted. Restore the parity condition and rerun the tests.",
}));

export function createSession({ challengeId, candidateName, userId }) {
  const challenge = db.prepare(`
    SELECT id, time_limit_minutes AS timeLimitMinutes, token_budget AS tokenBudget
    FROM challenges c
    WHERE c.id = ? AND c.status = 'published'
  `).get(challengeId);
  if (!challenge) return null;

  const id = randomUUID();
  db.prepare(`
    INSERT INTO candidate_sessions (id, challenge_id, candidate_name, user_id)
    VALUES (?, ?, ?, ?)
  `).run(id, challengeId, candidateName, userId);

  const session = {
    id,
    challengeId,
    candidateName,
    startedAt: new Date().toISOString(),
    tokenBudget: challenge.tokenBudget,
    tokensUsed: 0,
  };
  db.prepare("INSERT INTO code_revisions (session_id, code, revision_type) VALUES (?, '', 'autosave')")
    .run(id);
  return session;
}

export function expireSessionIfOverdue(sessionId, userId, code) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db.prepare(`
      SELECT status FROM candidate_sessions WHERE id = ? AND user_id = ?
    `).get(sessionId, userId);
    if (!existing) {
      db.exec("COMMIT");
      return false;
    }
    if (existing.status === "expired") {
      db.exec("COMMIT");
      return true;
    }

    const result = db.prepare(`
      UPDATE candidate_sessions
      SET status = 'expired', submitted_at = datetime('now'), updated_at = datetime('now'),
        code = COALESCE(?, code)
      WHERE id = ? AND user_id = ? AND status = 'in_progress'
        AND datetime(started_at, '+' || (
          SELECT time_limit_minutes FROM challenges WHERE id = candidate_sessions.challenge_id
        ) || ' minutes') <= datetime('now')
    `).run(code ?? null, sessionId, userId);
    if (result.changes === 1) {
      if (code !== undefined) {
        db.prepare("INSERT INTO code_revisions (session_id, code, revision_type) VALUES (?, ?, 'autosave')")
          .run(sessionId, code);
      }
      db.prepare(`
        INSERT INTO integrity_events (session_id, event_type, details_json)
        VALUES (?, 'session_expired', ?)
      `).run(sessionId, JSON.stringify({ reason: "time_limit_reached", codeLength: code?.length ?? null }));
    }
    db.exec("COMMIT");
    return result.changes === 1;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function expireOverdueSessions(userId) {
  const overdueSessions = db.prepare(`
    SELECT id FROM candidate_sessions
    WHERE user_id = ? AND status = 'in_progress'
      AND datetime(started_at, '+' || (
        SELECT time_limit_minutes FROM challenges WHERE id = candidate_sessions.challenge_id
      ) || ' minutes') <= datetime('now')
  `).all(userId);
  let expiredCount = 0;
  for (const session of overdueSessions) {
    if (expireSessionIfOverdue(session.id, userId)) expiredCount += 1;
  }
  return expiredCount;
}

export function recordAssistantTurn({ sessionId, userId, prompt, response, tokensUsed, contextTurnCount }) {
  expireSessionIfOverdue(sessionId, userId);
  db.exec("BEGIN");
  try {
    const session = db.prepare(`
      SELECT id, tokens_used AS tokensUsed, challenge_id AS challengeId
      FROM candidate_sessions
      WHERE id = ? AND user_id = ? AND status = 'in_progress'
    `).get(sessionId, userId);
    if (!session) {
      db.exec("ROLLBACK");
      return null;
    }
    const budget = db.prepare("SELECT token_budget AS tokenBudget FROM challenges WHERE id = ?")
      .get(session.challengeId).tokenBudget;
    if (session.tokensUsed + tokensUsed > budget) {
      db.exec("ROLLBACK");
      return { overBudget: true, tokensUsed: session.tokensUsed, tokenBudget: budget };
    }

    const result = db.prepare(`
      INSERT INTO prompt_turns (session_id, prompt, response, tokens_used, context_turn_count)
      VALUES (?, ?, ?, ?, ?)
    `).run(sessionId, prompt, response, tokensUsed, contextTurnCount);
    db.prepare("UPDATE candidate_sessions SET tokens_used = tokens_used + ? WHERE id = ?")
      .run(tokensUsed, sessionId);
    const total = session.tokensUsed + tokensUsed;
    db.exec("COMMIT");
    return {
      turn: {
        id: Number(result.lastInsertRowid),
        prompt,
        response,
        tokensUsed,
        createdAt: new Date().toISOString(),
      },
      tokensUsed: total,
      tokenBudget: budget,
    };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function listChallenges() {
  return db.prepare(`
    SELECT
      c.id,
      c.title,
      c.statement,
      c.language,
      c.time_limit_minutes AS timeLimitMinutes,
      c.token_budget AS tokenBudget,
      COUNT(t.id) AS testCount
    FROM challenges c
    LEFT JOIN test_cases t ON t.challenge_id = c.id
    GROUP BY c.id
    ORDER BY c.created_at ASC
  `).all();
}

export function getSession(sessionId, userId) {
  expireSessionIfOverdue(sessionId, userId);
  return db.prepare(`
    SELECT
      s.id,
      s.challenge_id AS challengeId,
      s.candidate_name AS candidateName,
      s.started_at AS startedAt,
      s.tokens_used AS tokensUsed,
      s.code,
      s.status,
      s.bug_injected AS bugInjected,
      s.debug_attempts AS debugAttempts,
      s.initial_passed AS initialPassed,
      c.token_budget AS tokenBudget,
      c.time_limit_minutes AS timeLimitMinutes,
      CAST(MAX(0, strftime('%s', datetime(s.started_at, '+' || c.time_limit_minutes || ' minutes')) - strftime('%s', 'now')) AS INTEGER) AS secondsRemaining,
      c.function_name AS functionName
    FROM candidate_sessions s
    JOIN challenges c ON c.id = s.challenge_id
    WHERE s.id = ? AND s.user_id = ?
  `).get(sessionId, userId) ?? null;
}

export function listAvailableChallenges(userId) {
  return db.prepare(`
    SELECT c.id, c.title, c.statement, c.language, c.function_name AS functionName, c.difficulty, c.languages_json AS languagesJson,
      c.time_limit_minutes AS timeLimitMinutes, c.token_budget AS tokenBudget, c.status,
      COUNT(DISTINCT CASE WHEN t.visibility = 'public' THEN t.id END) AS publicTestCount,
      COUNT(DISTINCT s.id) AS sessionCount
    FROM challenges c
    LEFT JOIN test_cases t ON t.challenge_id = c.id
    LEFT JOIN candidate_sessions s ON s.challenge_id = c.id AND s.user_id = ?
    WHERE c.status = 'published'
    GROUP BY c.id
    ORDER BY c.created_at DESC
  `).all(userId);
}

export function saveCodeRevision({ sessionId, userId, code, revisionType = "autosave" }) {
  expireSessionIfOverdue(sessionId, userId);
  const session = db.prepare(`
    SELECT code, bug_injected AS bugInjected
    FROM candidate_sessions
    WHERE id = ? AND user_id = ? AND status = 'in_progress'
  `).get(sessionId, userId);
  if (!session) return null;
  const revision = db.prepare(`
    UPDATE candidate_sessions SET code = ?, updated_at = datetime('now'),
      debug_attempts = CASE WHEN bug_injected = 1 AND code != ? THEN debug_attempts + 1 ELSE debug_attempts END
    WHERE id = ? AND user_id = ? AND status = 'in_progress'
  `).run(code, code, sessionId, userId);
  if (revision.changes !== 1) return null;
  const result = db.prepare(`
    INSERT INTO code_revisions (session_id, code, revision_type) VALUES (?, ?, ?)
  `).run(sessionId, code, revisionType);
  return { id: Number(result.lastInsertRowid), code };
}

export function getCandidateResults(userId) {
  return db.prepare(`
    SELECT s.id AS sessionId, s.challenge_id AS challengeId, c.title AS challengeTitle, s.status,
      s.started_at AS startedAt, s.submitted_at AS submittedAt, c.token_budget AS tokenBudget,
      s.tokens_used AS tokensUsed,
      CASE WHEN sc.evidence_json != '{}' THEN sc.prompt_quality END AS promptQuality,
      CASE WHEN sc.evidence_json != '{}' THEN sc.prompt_improvement END AS promptImprovement,
      CASE WHEN sc.evidence_json != '{}' THEN sc.test_cases END AS testCases,
      CASE WHEN sc.evidence_json != '{}' THEN sc.debug_test_cases END AS debugTestCases,
      sc.admin_feedback AS feedback
    FROM candidate_sessions s
    JOIN challenges c ON c.id = s.challenge_id
    LEFT JOIN scorecards sc ON sc.session_id = s.id
    WHERE s.user_id = ?
    ORDER BY s.started_at DESC
  `).all(userId);
}
