import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "codemaster-global-challenges-"));
process.env.DATABASE_PATH = join(temporaryDirectory, "assessment.sqlite");

const { createSession, db, expireSessionIfOverdue, getCandidateResults, getSession, listAvailableChallenges } = await import("./database.js");

after(() => {
  db.close();
  rmSync(temporaryDirectory, { recursive: true, force: true });
});

test("all candidates can see and start every published challenge without individual assignments", () => {
  const insertUser = db.prepare(`
    INSERT INTO users (id, name, email, password_hash, role)
    VALUES (?, ?, ?, 'test-hash', 'candidate')
  `);
  insertUser.run("candidate-one", "Candidate One", "one@example.test");
  insertUser.run("candidate-two", "Candidate Two", "two@example.test");

  db.prepare(`
    INSERT INTO challenges (id, title, statement, language, time_limit_minutes, token_budget, rubric_json, status)
    VALUES ('draft-challenge', 'Draft', 'Not yet available', 'javascript', 20, 1000, '{}', 'draft')
  `).run();

  const publishedChallengeId = db.prepare("SELECT id FROM challenges WHERE status = 'published' LIMIT 1").get().id;
  const firstCandidateChallenges = listAvailableChallenges("candidate-one").map((challenge) => challenge.id);
  const secondCandidateChallenges = listAvailableChallenges("candidate-two").map((challenge) => challenge.id);

  assert.deepEqual(firstCandidateChallenges, [publishedChallengeId]);
  assert.deepEqual(secondCandidateChallenges, firstCandidateChallenges);
  const session = createSession({
    challengeId: publishedChallengeId,
    candidateName: "Candidate One",
    userId: "candidate-one",
  });
  assert.ok(session);
  db.prepare("INSERT INTO scorecards (id, session_id, admin_feedback) VALUES (?, ?, ?)")
    .run("feedback-only-scorecard", session.id, "Review feedback");
  const candidateResult = getCandidateResults("candidate-one")[0];
  assert.equal(candidateResult.challengeId, publishedChallengeId);
  assert.equal(candidateResult.feedback, "Review feedback");
  assert.equal(candidateResult.promptQuality, null);
  db.prepare("UPDATE candidate_sessions SET started_at = datetime('now', '-36 minutes') WHERE id = ?")
    .run(session.id);
  assert.equal(expireSessionIfOverdue(session.id, "candidate-one", "function solution() { return 1; }"), true);
  const expiredSession = getSession(session.id, "candidate-one");
  assert.equal(expiredSession.status, "expired");
  assert.equal(expiredSession.code, "function solution() { return 1; }");
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM integrity_events WHERE session_id = ? AND event_type = 'session_expired'")
    .get(session.id).count, 1);
  assert.equal(getCandidateResults("candidate-one").filter((result) => result.status === "expired").length, 1);
  assert.ok(createSession({
    challengeId: publishedChallengeId,
    candidateName: "Candidate One",
    userId: "candidate-one",
  }), "a new attempt can start after expiry");
  assert.equal(createSession({
    challengeId: "draft-challenge",
    candidateName: "Candidate One",
    userId: "candidate-one",
  }), null);
});
