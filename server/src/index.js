import express from "express";
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import { createAssessmentHint } from "./assistant.js";
import {
  db,
  createSession,
  expireOverdueSessions,
  expireSessionIfOverdue,
  getCandidateResults,
  getSession,
  listAvailableChallenges,
  recordAssistantTurn,
  saveCodeRevision,
} from "./database.js";

const app = express();
const port = Number(process.env.PORT ?? 3001);
const scryptAsync = promisify(scrypt);
const authCookieName = "assessment_session";
const authCookieMaxAge = 7 * 24 * 60 * 60;
const runnerPath = join(dirname(fileURLToPath(import.meta.url)), "code-runner.js");

app.use(express.json({ limit: "256kb" }));

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function getAuthToken(request) {
  const cookie = request.headers.cookie
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${authCookieName}=`));
  return cookie?.slice(authCookieName.length + 1) ?? null;
}

function setAuthCookie(response, token) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader(
    "Set-Cookie",
    `${authCookieName}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${authCookieMaxAge}${secure}`,
  );
}

function findAuthenticatedUser(token) {
  if (!token) return null;
  return db.prepare(`
    SELECT u.id, u.name, u.email, u.role
    FROM auth_sessions a
    JOIN users u ON u.id = a.user_id
    WHERE a.token_hash = ? AND a.expires_at > datetime('now') AND u.is_active = 1
  `).get(hashToken(token)) ?? null;
}

async function hashPassword(password, salt = randomBytes(16).toString("hex")) {
  const derivedKey = await scryptAsync(password, salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  return `${salt}:${Buffer.from(derivedKey).toString("hex")}`;
}

async function verifyPassword(password, storedHash) {
  const [salt, expectedHex] = storedHash.split(":");
  if (!salt || !expectedHex) return false;
  const actualHex = (await hashPassword(password, salt)).split(":")[1];
  const actual = Buffer.from(actualHex, "hex");
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function createAuthSession(userId) {
  const token = randomBytes(32).toString("base64url");
  db.prepare(`
    INSERT INTO auth_sessions (id, user_id, token_hash, expires_at)
    VALUES (?, ?, ?, datetime('now', '+7 days'))
  `).run(randomUUID(), userId, hashToken(token));
  return token;
}

function requireAuth(request, response, next) {
  const token = getAuthToken(request);
  if (!token) return response.status(401).json({ error: "Please sign in to continue." });
  const user = findAuthenticatedUser(token);
  if (!user) return response.status(401).json({ error: "Your session has expired. Please sign in again." });
  request.user = user;
  return next();
}

function requireRole(role) {
  return (request, response, next) => {
    if (!request.user) return response.status(401).json({ error: "Please sign in to continue." });
    if (request.user.role !== role) return response.status(403).json({ error: "You do not have permission to access this resource." });
    return next();
  };
}

const requireAdmin = [requireAuth, requireRole("admin")];
const requireCandidate = [requireAuth, requireRole("candidate")];

function validationError(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function validateChallenge(body) {
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  const statement = typeof body?.statement === "string" ? body.statement.trim() : "";
  const languages = Array.isArray(body?.languages)
    ? [...new Set(body.languages.filter((language) => typeof language === "string").map((language) => language.trim().toLowerCase()))]
    : [];
  const difficulty = body?.difficulty;
  const timeLimitMinutes = Number(body?.timeLimitMinutes);
  const tokenBudget = Number(body?.tokenBudget);
  const status = body?.status ?? "draft";
  const tests = Array.isArray(body?.tests) ? body.tests : [];

  if (!title || title.length > 160) throw validationError("Challenge title is required and must be 160 characters or fewer.");
  if (!statement || statement.length > 12000) throw validationError("Problem statement is required and must be 12,000 characters or fewer.");
  if (languages.length === 0 || languages.some((language) => !/^[a-z0-9+#.-]{2,30}$/.test(language))) {
    throw validationError("Select at least one valid supported language.");
  }
  if (languages.some((language) => language !== "javascript")) {
    throw validationError("The current code evaluation runner supports JavaScript only.");
  }
  if (!["beginner", "intermediate", "advanced"].includes(difficulty)) throw validationError("Choose a valid difficulty.");
  if (!Number.isInteger(timeLimitMinutes) || timeLimitMinutes < 5 || timeLimitMinutes > 240) throw validationError("Duration must be between 5 and 240 minutes.");
  if (!Number.isInteger(tokenBudget) || tokenBudget < 100 || tokenBudget > 100000) throw validationError("Token budget must be between 100 and 100,000.");
  if (!["draft", "published", "closed"].includes(status)) throw validationError("Choose a valid assessment status.");
  if (tests.length > 50) throw validationError("A challenge can have at most 50 test cases.");

  const cleanTests = tests.map((test) => {
    if (!test || typeof test.name !== "string" || !test.name.trim()) throw validationError("Every test case needs a name.");
    if (!["public", "hidden"].includes(test.visibility)) throw validationError("Test case visibility must be public or hidden.");
    let input;
    let expected;
    try {
      input = typeof test.input === "string" ? JSON.parse(test.input) : test.input;
      expected = typeof test.expected === "string" ? JSON.parse(test.expected) : test.expected;
    } catch {
      throw validationError(`Test case "${test.name}" input and expected output must be valid JSON.`);
    }
    return {
      id: typeof test.id === "string" ? test.id : randomUUID(),
      name: test.name.trim().slice(0, 120),
      input,
      expected,
      visibility: test.visibility,
      weight: Math.max(1, Math.min(20, Number.isInteger(Number(test.weight)) ? Number(test.weight) : 1)),
    };
  });
  if (cleanTests.length === 0) throw validationError("Add at least one public or hidden test case.");
  if (!cleanTests.some((test) => test.visibility === "public")) throw validationError("Add at least one public test case.");

  const rubric = body?.rubric && typeof body.rubric === "object" ? body.rubric : {};
  const rubricValues = ["promptQuality", "promptImprovement", "testCases", "debugTestCases"].map((key) => Number(rubric[key]));
  if (rubricValues.some((value) => !Number.isFinite(value) || value < 0) || rubricValues.reduce((sum, value) => sum + value, 0) !== 100) {
    throw validationError("Scoring criteria must be non-negative and total exactly 100 points.");
  }
  const bugInjection = body?.bugInjection;
  if (!bugInjection || typeof bugInjection.find !== "string" || !bugInjection.find.trim() ||
      typeof bugInjection.replace !== "string" || !bugInjection.replace.trim() ||
      bugInjection.find.length > 500 || bugInjection.replace.length > 500 ||
      bugInjection.find === bugInjection.replace) {
    throw validationError("Configure distinct find and replace code snippets for reproducible bug injection.");
  }
  const functionName = typeof body.functionName === "string" ? body.functionName.trim() : "";
  if (functionName && !/^[A-Za-z_$][\w$]{0,99}$/.test(functionName)) {
    throw validationError("Function name must be a valid JavaScript identifier.");
  }

  return {
    title,
    statement,
    languages,
    difficulty,
    timeLimitMinutes,
    tokenBudget,
    status,
    tests: cleanTests,
    functionName,
    bugInjection: {
      find: bugInjection.find,
      replace: bugInjection.replace,
      description: typeof bugInjection.description === "string"
        ? bugInjection.description.trim().slice(0, 500)
        : "A reproducible bug was injected. Use the failing tests to locate and fix it.",
    },
    rubric: {
      promptQuality: rubricValues[0],
      promptImprovement: rubricValues[1],
      testCases: rubricValues[2],
      debugTestCases: rubricValues[3],
    },
  };
}

function runIsolatedTests({ code, functionName, tests }) {
  return new Promise((resolve, reject) => {
    const args = [
      "--permission",
      "--disable-proto=throw",
      "--max-old-space-size=64",
      runnerPath,
    ];
    const child = spawn(process.execPath, args, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH ?? "",
        SystemRoot: process.env.SystemRoot ?? "",
        TEMP: process.env.TEMP ?? "",
        TMP: process.env.TMP ?? "",
      },
    });
    const timeoutMs = Math.min(15000, 2500 + tests.length * 250);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 1024 * 1024) child.kill();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (stderr.length > 16384) child.kill();
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("close", (codeValue) => {
      clearTimeout(timeout);
      if (timedOut) return reject(new Error("Code execution exceeded the runner time limit."));
      if (stdout.length > 1024 * 1024) return reject(new Error("Runner output exceeded the output limit."));
      if (codeValue !== 0) {
        return reject(new Error(stderr.trim().slice(-800) || "Restricted JavaScript runner failed to start."));
      }
      try {
        const result = JSON.parse(stdout);
        if (result.error) return reject(new Error(result.error));
        if (!Array.isArray(result.results) || result.results.length !== tests.length) {
          return reject(new Error("Runner returned an invalid test result."));
        }
        return resolve(result);
      } catch {
        return reject(new Error("Runner returned an invalid response."));
      }
    });
    child.stdin.end(JSON.stringify({ code, functionName, tests }));
  });
}

function calculateTestScore(results, rubricPoints) {
  const totalWeight = results.reduce((sum, test) => sum + test.weight, 0);
  if (!totalWeight) return 0;
  const passedWeight = results.reduce((sum, test, index) => sum + (test.passed ? test.weight : 0), 0);
  return Math.round((passedWeight / totalWeight) * rubricPoints * 100) / 100;
}

function updateRubricScore(sessionId, updates, evidenceUpdates) {
  const existing = db.prepare(`
    SELECT prompt_quality AS promptQuality, prompt_improvement AS promptImprovement,
      test_cases AS testCases, debug_test_cases AS debugTestCases, evidence_json AS evidenceJson
    FROM scorecards WHERE session_id = ?
  `).get(sessionId);
  const evidence = existing ? JSON.parse(existing.evidenceJson || "{}") : {};
  const score = {
    promptQuality: existing?.promptQuality ?? 0,
    promptImprovement: existing?.promptImprovement ?? 0,
    testCases: existing?.testCases ?? 0,
    debugTestCases: existing?.debugTestCases ?? 0,
    ...updates,
  };
  const id = randomUUID();
  db.prepare(`
    INSERT INTO scorecards
      (id, session_id, prompt_quality, prompt_improvement, test_cases, debug_test_cases, evidence_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      prompt_quality = excluded.prompt_quality,
      prompt_improvement = excluded.prompt_improvement,
      test_cases = excluded.test_cases,
      debug_test_cases = excluded.debug_test_cases,
      evidence_json = excluded.evidence_json
  `).run(id, sessionId, score.promptQuality, score.promptImprovement, score.testCases, score.debugTestCases, JSON.stringify({ ...evidence, ...evidenceUpdates }));
}

function calculatePromptScores(sessionId) {
  const turns = db.prepare("SELECT prompt FROM prompt_turns WHERE session_id = ? ORDER BY id").all(sessionId);
  const initialPrompt = turns[0]?.prompt ?? "";
  const promptChecks = [
    { key: "specificTask", label: "States a concrete task", pattern: /\b(write|create|implement|build|return|calculate|find|sort|sum|function)\b/i },
    { key: "inputOutput", label: "Describes input or expected output", pattern: /\b(input|output|array|list|return|result|number|string|function)\b/i },
    { key: "constraints", label: "Includes a constraint or edge case", pattern: /\b(edge|empty|null|negative|positive|zero|duplicate|sorted|without|must|should|constraint)\b/i },
    { key: "focused", label: "Provides a focused, actionable prompt", pattern: /.{24,1200}/s },
  ];
  const promptEvidence = promptChecks.map((check) => ({
    criterion: check.label,
    earned: check.pattern.test(initialPrompt) ? 10 : 0,
    possible: 10,
  }));
  const promptQuality = promptEvidence.reduce((sum, item) => sum + item.earned, 0);

  const followUps = turns.slice(1).map((turn) => turn.prompt);
  const improvementChecks = [
    { criterion: "References observed feedback or failure", pattern: /\b(fail|failed|error|test|expected|actual|output|case|bug)\b/i },
    { criterion: "Gives a targeted next action", pattern: /\b(fix|change|update|correct|handle|explain|only|specific|instead)\b/i },
  ];
  const improvementEvidence = improvementChecks.map((check) => ({
    criterion: check.criterion,
    earned: followUps.some((prompt) => check.pattern.test(prompt)) ? 5 : 0,
    possible: 5,
  }));
  const promptImprovement = improvementEvidence.reduce((sum, item) => sum + item.earned, 0);

  updateRubricScore(sessionId, { promptQuality, promptImprovement }, {
    promptQuality: { score: promptQuality, maximum: 40, checks: promptEvidence },
    promptImprovement: {
      score: promptImprovement,
      maximum: 10,
      followUpCount: followUps.length,
      checks: improvementEvidence,
    },
  });
}

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function columnName(index) {
  let name = "";
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    name = String.fromCharCode(65 + ((value - 1) % 26)) + name;
  }
  return name;
}

function worksheetXml(headers, rows) {
  const allRows = [headers, ...rows.map((row) => headers.map((header) => row[header]))];
  const sheetRows = allRows.map((values, rowIndex) => {
    const cells = values.map((value, columnIndex) => {
      const reference = `${columnName(columnIndex)}${rowIndex + 1}`;
      if (typeof value === "number" && Number.isFinite(value)) return `<c r="${reference}"><v>${value}</v></c>`;
      if (typeof value === "boolean") return `<c r="${reference}" t="b"><v>${value ? 1 : 0}</v></c>`;
      const text = escapeXml(value);
      return `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
    }).join("");
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`;
}

function makeExcelWorkbook(sheets) {
  const contentTypes = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    ...sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`),
    "</Types>",
  ].join("");
  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((sheet, index) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}</Relationships>`;
  const files = {
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    "xl/workbook.xml": strToU8(workbookXml),
    "xl/_rels/workbook.xml.rels": strToU8(workbookRels),
  };
  sheets.forEach((sheet, index) => {
    files[`xl/worksheets/sheet${index + 1}.xml`] = strToU8(worksheetXml(sheet.headers, sheet.rows));
  });
  return Buffer.from(zipSync(files));
}

async function seedDemoAccounts() {
  const accounts = [
    { id: "demo-admin", name: "Demo Admin", email: "admin@craftloop.demo", role: "admin", password: "AdminDemo2026!" },
    ...Array.from({ length: 5 }, (_, index) => ({
      id: `demo-candidate-${index + 1}`,
      name: `Demo Candidate ${index + 1}`,
      email: `candidate${index + 1}@craftloop.demo`,
      role: "candidate",
      password: "CandidateDemo2026!",
    })),
  ];

  for (const account of accounts) {
    let user = db.prepare("SELECT id FROM users WHERE email = ?").get(account.email);
    if (!user) {
      const passwordHash = await hashPassword(account.password);
      db.prepare(`
        INSERT INTO users (id, name, email, password_hash, role, is_active)
        VALUES (?, ?, ?, ?, ?, 1)
      `).run(account.id, account.name, account.email, passwordHash, account.role);
      user = { id: account.id };
    }
    if (account.role !== "candidate") continue;

    const candidateNumber = Number(account.id.slice(-1));
    const completedId = `demo-completed-${candidateNumber}`;
    const existing = db.prepare("SELECT id FROM candidate_sessions WHERE id = ?").get(completedId);
    if (existing) continue;

    const promptQuality = [32, 27, 36, 24, 34][candidateNumber - 1];
    const promptImprovement = [8, 6, 9, 7, 8][candidateNumber - 1];
    const testCases = [27, 21, 30, 18, 24][candidateNumber - 1];
    const debugTestCases = [18, 14, 17, 12, 19][candidateNumber - 1];
    const total = promptQuality + promptImprovement + testCases + debugTestCases;
    const tokens = [1140, 2250, 980, 3120, 1670][candidateNumber - 1];
    const sessionId = completedId;
    const startedOffset = `${candidateNumber} days`;

    db.prepare(`
      INSERT INTO candidate_sessions
        (id, challenge_id, candidate_name, user_id, status, started_at, submitted_at, tokens_used, code, bug_injected, debug_attempts)
      VALUES (?, 'sum-even-numbers', ?, ?, 'submitted', datetime('now', ?), datetime('now', ?), ?, ?, 1, ?)
    `).run(
      sessionId,
      account.name,
      user.id,
      `-${startedOffset}`,
      `-${startedOffset}`,
      tokens,
      "function sumEvenNumbers(numbers) { return numbers.filter((n) => n % 2 === 0).reduce((a, n) => a + n, 0); }",
      candidateNumber,
    );
    db.prepare(`
      INSERT INTO scorecards
        (id, session_id, prompt_quality, prompt_improvement, test_cases, debug_test_cases, evidence_json, admin_feedback)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `demo-score-${candidateNumber}`,
      sessionId,
      promptQuality,
      promptImprovement,
      testCases,
      debugTestCases,
      JSON.stringify({
        total,
        rubric: { promptQuality: 40, promptImprovement: 10, testCases: 30, debugTestCases: 20 },
        synthetic: true,
        note: "Illustrative demo scorecard; not produced from a real test execution.",
      }),
      "Synthetic demo feedback: clear approach; review edge-case coverage and consider a more concise follow-up prompt.",
    );
    db.prepare(`
      INSERT INTO prompt_turns (session_id, prompt, response, tokens_used, context_turn_count, created_at)
      VALUES (?, ?, ?, ?, 0, datetime('now', ?))
    `).run(sessionId, "Write a JavaScript function to sum even integers; handle empty arrays and do not mutate input.", "Demo-generated initial implementation.", Math.floor(tokens * 0.62), `-${startedOffset}`);
    db.prepare(`
      INSERT INTO prompt_turns (session_id, prompt, response, tokens_used, context_turn_count, created_at)
      VALUES (?, ?, ?, ?, 1, datetime('now', ?))
    `).run(sessionId, "The negative-number test failed. Correct the condition and explain briefly.", "Demo-generated corrected implementation with negative-even support.", tokens - Math.floor(tokens * 0.62), `-${startedOffset}`);
    db.prepare("INSERT INTO code_revisions (session_id, code, revision_type) VALUES (?, ?, 'submission')")
      .run(sessionId, "function sumEvenNumbers(numbers) { return numbers.filter((n) => n % 2 === 0).reduce((a, n) => a + n, 0); }");
    db.prepare(`
      INSERT INTO test_runs (id, session_id, phase, status, results_json, created_at)
      VALUES (?, ?, 'debug', 'passed', ?, datetime('now', ?))
    `).run(
      `demo-run-${candidateNumber}`,
      sessionId,
      JSON.stringify([
        { name: "Basic even values", visibility: "public", passed: true },
        { name: "Empty array", visibility: "public", passed: true },
        { name: "Negative values", visibility: "hidden", passed: true },
        { name: "No even values", visibility: "hidden", passed: true },
      ]),
      `-${startedOffset}`,
    );
  }
}

app.post("/api/auth/signup", async (request, response, next) => {
  const name = typeof request.body?.name === "string" ? request.body.name.trim() : "";
  const email = typeof request.body?.email === "string" ? request.body.email.trim().toLowerCase() : "";
  const password = typeof request.body?.password === "string" ? request.body.password : "";
  if (name.length < 2 || name.length > 80) return response.status(400).json({ error: "Name must be between 2 and 80 characters." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return response.status(400).json({ error: "Enter a valid email address." });
  if (password.length < 8 || password.length > 128) return response.status(400).json({ error: "Password must be between 8 and 128 characters." });

  try {
    const id = randomUUID();
    const passwordHash = await hashPassword(password);
    db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, 'candidate')")
      .run(id, name, email, passwordHash);
    const token = createAuthSession(id);
    setAuthCookie(response, token);
    return response.status(201).json({ user: { id, name, email, role: "candidate" } });
  } catch (error) {
    if (error.code === "ERR_SQLITE_CONSTRAINT_UNIQUE" || error.code === "SQLITE_CONSTRAINT_UNIQUE" || (error instanceof Error && error.message.includes("UNIQUE constraint failed: users.email"))) {
      return response.status(409).json({ error: "An account with this email already exists." });
    }
    return next(error);
  }
});

app.post("/api/auth/login", async (request, response, next) => {
  const email = typeof request.body?.email === "string" ? request.body.email.trim().toLowerCase() : "";
  const password = typeof request.body?.password === "string" ? request.body.password : "";
  if (!email || !password) return response.status(400).json({ error: "Email and password are required." });
  try {
    const user = db.prepare(`
      SELECT id, name, email, role, password_hash AS passwordHash, is_active AS isActive
      FROM users WHERE email = ?
    `).get(email);
    if (!user || !user.isActive || !(await verifyPassword(password, user.passwordHash))) {
      return response.status(401).json({ error: "Email or password is incorrect." });
    }
    const token = createAuthSession(user.id);
    setAuthCookie(response, token);
    return response.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role } });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/auth/me", (request, response) => {
  response.json({ user: findAuthenticatedUser(getAuthToken(request)) });
});

app.post("/api/auth/logout", (request, response) => {
  const token = getAuthToken(request);
  if (token) db.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(hashToken(token));
  response.setHeader("Set-Cookie", `${authCookieName}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
  response.status(204).end();
});

app.get("/api/health", (_request, response) => response.json({ status: "ok", database: "connected" }));

app.get("/api/candidate/dashboard", ...requireCandidate, (request, response) => {
  expireOverdueSessions(request.user.id);
  const activeSession = db.prepare(`
    SELECT s.id, s.challenge_id AS challengeId, s.started_at AS startedAt, s.tokens_used AS tokensUsed,
      s.code, s.status, s.bug_injected AS bugInjected, s.debug_attempts AS debugAttempts,
      c.token_budget AS tokenBudget
    FROM candidate_sessions s JOIN challenges c ON c.id = s.challenge_id
    WHERE s.user_id = ? AND s.status = 'in_progress'
    ORDER BY s.updated_at DESC LIMIT 1
  `).get(request.user.id) ?? null;
  response.json({
    user: request.user,
    challenges: listAvailableChallenges(request.user.id),
    results: getCandidateResults(request.user.id),
    activeSession,
  });
});

app.get("/api/challenges", requireAuth, (request, response) => {
  if (request.user.role === "admin") {
    return response.json({
      challenges: db.prepare("SELECT id, title, statement, language, difficulty, time_limit_minutes AS timeLimitMinutes, token_budget AS tokenBudget, status FROM challenges ORDER BY created_at DESC").all(),
    });
  }
  return response.json({ challenges: listAvailableChallenges(request.user.id) });
});

app.post("/api/sessions", ...requireCandidate, (request, response) => {
  const challengeId = typeof request.body?.challengeId === "string" ? request.body.challengeId : "";
  if (!challengeId) return response.status(400).json({ error: "challengeId is required." });
  expireOverdueSessions(request.user.id);
  const activeSession = db.prepare("SELECT id FROM candidate_sessions WHERE user_id = ? AND status = 'in_progress' LIMIT 1")
    .get(request.user.id);
  if (activeSession) return response.status(409).json({ error: "Finish your active assessment before starting another." });
  const session = createSession({ challengeId, candidateName: request.user.name, userId: request.user.id });
  if (!session) return response.status(404).json({ error: "Challenge not found or not published." });
  return response.status(201).json({ session });
});

app.post("/api/sessions/:sessionId/expire", ...requireCandidate, (request, response) => {
  const code = request.body?.code;
  if (code !== undefined && (typeof code !== "string" || code.length > 100000)) {
    return response.status(400).json({ error: "Code must be a string no longer than 100,000 characters." });
  }
  expireSessionIfOverdue(request.params.sessionId, request.user.id, code);
  const session = getSession(request.params.sessionId, request.user.id);
  if (!session) return response.status(404).json({ error: "Assessment session not found." });
  if (session.status !== "expired") {
    return response.status(409).json({ error: "The assessment time limit has not expired yet." });
  }
  return response.json({ expired: true, sessionId: session.id });
});

app.get("/api/sessions/:sessionId", ...requireCandidate, (request, response) => {
  const session = getSession(request.params.sessionId, request.user.id);
  if (!session) return response.status(404).json({ error: "Session not found." });
  const turns = db.prepare(`
    SELECT id, prompt, response, tokens_used AS tokensUsed, created_at AS createdAt
    FROM prompt_turns WHERE session_id = ? ORDER BY id ASC
  `).all(session.id);
  const challenge = db.prepare(`
    SELECT c.id, c.title, c.statement, c.difficulty, c.function_name AS functionName, c.languages_json AS languagesJson,
      c.time_limit_minutes AS timeLimitMinutes, c.token_budget AS tokenBudget
    FROM challenges c WHERE c.id = ?
  `).get(session.challengeId);
  const publicTests = db.prepare(`
    SELECT id, name, input_json AS inputJson, expected_json AS expectedJson
    FROM test_cases WHERE challenge_id = ? AND visibility = 'public'
  `).all(session.challengeId);
  const revisions = db.prepare(`
    SELECT id, revision_type AS revisionType, created_at AS createdAt
    FROM code_revisions WHERE session_id = ? ORDER BY id DESC LIMIT 20
  `).all(session.id);
  response.json({ session, challenge, turns, publicTests, revisions });
});

app.put("/api/sessions/:sessionId/code", ...requireCandidate, (request, response) => {
  const code = typeof request.body?.code === "string" ? request.body.code : null;
  if (code === null || code.length > 100000) return response.status(400).json({ error: "Code is required and must be no more than 100,000 characters." });
  const revision = saveCodeRevision({
    sessionId: request.params.sessionId,
    userId: request.user.id,
    code,
    revisionType: "autosave",
  });
  if (!revision) return response.status(404).json({ error: "Active session not found." });
  return response.json({ saved: true, revisionId: revision.id });
});

app.post("/api/sessions/:sessionId/assist", ...requireCandidate, (request, response) => {
  const prompt = typeof request.body?.prompt === "string" ? request.body.prompt.trim() : "";
  if (!prompt) return response.status(400).json({ error: "A non-empty prompt is required." });
  if (prompt.length > 4000) return response.status(413).json({ error: "Prompt must be 4,000 characters or fewer." });
  const workspaceError = typeof request.body?.workspaceError === "string"
    ? request.body.workspaceError.trim().slice(0, 600)
    : "";
  const session = getSession(request.params.sessionId, request.user.id);
  if (!session || session.status !== "in_progress") return response.status(404).json({ error: "An active session was not found." });

  const recentTurns = db.prepare("SELECT prompt, response FROM prompt_turns WHERE session_id = ? ORDER BY id DESC LIMIT 5").all(session.id).reverse();
  const responseText = createAssessmentHint({
    prompt,
    bugInjected: Boolean(session.bugInjected),
    hasCode: typeof request.body?.code === "string" && request.body.code.trim().length > 0,
    workspaceError,
    recentResponses: recentTurns.map((turn) => turn.response),
  });
  const recordedPrompt = workspaceError
    ? `${prompt}\n\nWorkspace error context: ${workspaceError}`
    : prompt;
  const estimatedTokens = Math.max(1, Math.ceil((prompt.length + workspaceError.length + responseText.length + JSON.stringify(recentTurns).length) / 4));
  const result = recordAssistantTurn({
    sessionId: session.id,
    userId: request.user.id,
    prompt: recordedPrompt,
    response: responseText,
    tokensUsed: estimatedTokens,
    contextTurnCount: recentTurns.length,
  });
  if (!result) return response.status(404).json({ error: "Session is no longer active." });
  if (result.overBudget) return response.status(429).json({
    error: "This request would exceed your token budget. Shorten the prompt and include only relevant context.",
    tokensUsed: result.tokensUsed,
    tokenBudget: result.tokenBudget,
  });
  calculatePromptScores(session.id);
  return response.json(result);
});

app.post("/api/sessions/:sessionId/run-tests", ...requireCandidate, async (request, response, next) => {
  const session = getSession(request.params.sessionId, request.user.id);
  if (!session || session.status !== "in_progress") return response.status(404).json({ error: "An active assessment session was not found." });
  const code = typeof request.body?.code === "string" ? request.body.code : session.code;
  if (!code.trim()) return response.status(400).json({ error: "Add a solution before running tests." });
  if (code.length > 100000) return response.status(400).json({ error: "Code must be no more than 100,000 characters." });

  const challenge = db.prepare(`
    SELECT rubric_json AS rubricJson, bug_injection_json AS bugInjectionJson,
      function_name AS functionName
    FROM challenges WHERE id = ?
  `).get(session.challengeId);
  const tests = db.prepare(`
    SELECT id, name, input_json AS inputJson, expected_json AS expectedJson,
      visibility, weight
    FROM test_cases WHERE challenge_id = ?
    ORDER BY CASE visibility WHEN 'public' THEN 0 ELSE 1 END, rowid
  `).all(session.challengeId).map((test) => ({
    ...test,
    input: JSON.parse(test.inputJson),
    expected: JSON.parse(test.expectedJson),
  }));
  if (tests.length === 0 || tests.length > 50) return response.status(409).json({ error: "This challenge has no runnable test set or exceeds the 50-case limit." });

  try {
    const saved = saveCodeRevision({
      sessionId: session.id,
      userId: request.user.id,
      code,
      revisionType: session.bugInjected ? "debug" : "autosave",
    });
    if (!saved) return response.status(404).json({ error: "Active assessment session was not found." });

    const execution = await runIsolatedTests({
      code,
      functionName: challenge.functionName,
      tests,
    });
    const fullResults = tests.map((test, index) => ({
      id: test.id,
      name: test.name,
      input: test.input,
      expected: test.expected,
      actual: execution.results[index].actual,
      passed: execution.results[index].passed,
      error: execution.results[index].error,
      visibility: test.visibility,
      weight: test.weight,
    }));
    const passed = fullResults.every((test) => test.passed);
    const phase = session.bugInjected ? "debug" : "initial";
    const runStatus = passed ? "passed" : "failed";
    const runId = randomUUID();

    db.exec("BEGIN");
    try {
      db.prepare(`
        INSERT INTO test_runs (id, session_id, phase, status, results_json, code_hash)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        runId,
        session.id,
        phase,
        runStatus,
        JSON.stringify(fullResults),
        createHash("sha256").update(code).digest("hex"),
      );

      const rubric = JSON.parse(challenge.rubricJson);
      if (phase === "initial") {
        const score = calculateTestScore(fullResults, rubric.testCases);
        updateRubricScore(session.id, { testCases: score }, {
          initialTestRuns: {
            runId,
            passed,
            score,
            maximum: rubric.testCases,
            visiblePassed: fullResults.filter((test) => test.visibility === "public" && test.passed).length,
            visibleTotal: fullResults.filter((test) => test.visibility === "public").length,
            hiddenPassed: fullResults.filter((test) => test.visibility === "hidden" && test.passed).length,
            hiddenTotal: fullResults.filter((test) => test.visibility === "hidden").length,
          },
        });
      } else {
        const score = calculateTestScore(fullResults, rubric.debugTestCases);
        updateRubricScore(session.id, { debugTestCases: score }, {
          debugTestCases: {
            runId,
            passed,
            score,
            maximum: rubric.debugTestCases,
            visiblePassed: fullResults.filter((test) => test.visibility === "public" && test.passed).length,
            visibleTotal: fullResults.filter((test) => test.visibility === "public").length,
            hiddenPassed: fullResults.filter((test) => test.visibility === "hidden" && test.passed).length,
            hiddenTotal: fullResults.filter((test) => test.visibility === "hidden").length,
          },
        });
      }

      let bugInjected = Boolean(session.bugInjected);
      let injectedCode;
      let bugDescription;
      let injectionError;
      if (phase === "initial" && passed && !session.initialPassed) {
        const bug = JSON.parse(challenge.bugInjectionJson || "{}");
        const matchIndex = typeof bug.find === "string" ? code.indexOf(bug.find) : -1;
        if (matchIndex < 0 || typeof bug.replace !== "string" || bug.replace === bug.find) {
          injectionError = "All initial tests passed, but the configured bug could not be injected into this solution. Ask the administrator to check the challenge's bug transform.";
          db.prepare("UPDATE candidate_sessions SET initial_passed = 1, baseline_code = ? WHERE id = ? AND user_id = ?")
            .run(code, session.id, request.user.id);
        } else {
          injectedCode = `${code.slice(0, matchIndex)}${bug.replace}${code.slice(matchIndex + bug.find.length)}`;
          bugDescription = bug.description || "A reproducible bug was introduced. Use the test feedback to find and fix it.";
          db.prepare(`
            UPDATE candidate_sessions SET initial_passed = 1, baseline_code = ?, code = ?,
              bug_injected = 1, updated_at = datetime('now')
            WHERE id = ? AND user_id = ?
          `).run(code, injectedCode, session.id, request.user.id);
          db.prepare(`
            INSERT INTO code_revisions (session_id, code, revision_type) VALUES (?, ?, 'bug_injection')
          `).run(session.id, injectedCode);
          db.prepare(`
            INSERT INTO integrity_events (session_id, event_type, details_json)
            VALUES (?, 'bug_injected', ?)
          `).run(session.id, JSON.stringify({ runId, challengeId: session.challengeId }));
          bugInjected = true;
        }
      }
      db.exec("COMMIT");

      const publicResults = fullResults
        .filter((test) => test.visibility === "public")
        .map(({ id, name, input, expected, actual, passed: testPassed, error }) => ({
          id, name, input, expected, actual, passed: testPassed, error,
        }));
      const hiddenResults = fullResults.filter((test) => test.visibility === "hidden");
      const phaseComplete = phase === "debug" && passed;
      return response.json({
        runId,
        phase,
        status: runStatus,
        passed,
        results: publicResults,
        hiddenSummary: {
          passed: hiddenResults.filter((test) => test.passed).length,
          total: hiddenResults.length,
          allPassed: hiddenResults.every((test) => test.passed),
        },
        testScore: calculateTestScore(fullResults, JSON.parse(challenge.rubricJson)[phase === "initial" ? "testCases" : "debugTestCases"]),
        bugInjected,
        ...(injectedCode ? { injectedCode, bugDescription } : {}),
        ...(injectionError ? { warning: injectionError } : {}),
        phaseComplete,
        message: injectedCode
          ? "All initial tests passed. A reproducible bug was injected into your editor; debug the changed code and rerun tests."
          : phaseComplete
            ? "Debug tests passed. Your solution is ready for final submission."
            : passed && phase === "initial"
              ? "Initial tests passed."
              : "Review the failing public tests, refine your code, and run tests again.",
      });
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } catch (error) {
    if (error instanceof Error && /timed out|runner|spawn|permission/i.test(error.message)) {
      return response.status(503).json({
        error: `Restricted test runner could not complete: ${error.message.slice(0, 300)}`,
      });
    }
    return next(error);
  }
});

app.post("/api/sessions/:sessionId/inject-bug", ...requireCandidate, (_request, response) => {
  response.status(409).json({ error: "Bug injection is automatic after the first successful full test run. Run your tests to trigger it." });
});

app.post("/api/sessions/:sessionId/submit", ...requireCandidate, (request, response) => {
  const session = getSession(request.params.sessionId, request.user.id);
  if (!session || session.status !== "in_progress") return response.status(404).json({ error: "Active session not found." });
  const code = typeof request.body?.code === "string" ? request.body.code : session.code;
  if (code.length > 100000) return response.status(400).json({ error: "Code must be no more than 100,000 characters." });
  const lastDebugRun = db.prepare(`
    SELECT status, code_hash AS codeHash FROM test_runs WHERE session_id = ? AND phase = 'debug'
    ORDER BY created_at DESC LIMIT 1
  `).get(session.id);
  const submittedCodeHash = createHash("sha256").update(code).digest("hex");
  if (!session.bugInjected || !lastDebugRun || lastDebugRun.status !== "passed" || lastDebugRun.codeHash !== submittedCodeHash) {
    return response.status(409).json({ error: "Complete the initial tests, debug the injected bug, and pass the debug tests before submitting." });
  }
  expireSessionIfOverdue(session.id, request.user.id);
  const submitted = db.prepare(`
    UPDATE candidate_sessions SET code = ?, status = 'submitted', submitted_at = datetime('now'), updated_at = datetime('now')
    WHERE id = ? AND user_id = ? AND status = 'in_progress'
  `).run(code, session.id, request.user.id);
  if (submitted.changes !== 1) return response.status(409).json({ error: "The assessment expired before submission was saved." });
  db.prepare("INSERT INTO code_revisions (session_id, code, revision_type) VALUES (?, ?, 'submission')").run(session.id, code);
  const testRun = db.prepare(`
    SELECT results_json AS resultsJson FROM test_runs
    WHERE session_id = ? AND phase = 'debug' AND status = 'passed'
    ORDER BY created_at DESC LIMIT 1
  `).get(session.id);
  db.prepare("INSERT INTO integrity_events (session_id, event_type, details_json) VALUES (?, 'final_submission', ?)")
    .run(session.id, JSON.stringify({ codeLength: code.length, finalTestRun: true }));
  return response.json({
    submitted: true,
    totalScore: db.prepare(`
      SELECT prompt_quality + prompt_improvement + test_cases + debug_test_cases AS total
      FROM scorecards WHERE session_id = ?
    `).get(session.id)?.total ?? 0,
    scoringStatus: "complete",
    message: `Submission saved. All tests passed. Final test evidence: ${JSON.parse(testRun.resultsJson).filter((test) => test.passed).length} cases.`,
  });
});

app.get("/api/candidate/results", ...requireCandidate, (request, response) => {
  response.json({ results: getCandidateResults(request.user.id) });
});

app.get("/api/admin/overview", ...requireAdmin, (_request, response) => {
  const counts = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM users WHERE role = 'candidate' AND is_active = 1) AS activeCandidates,
      (SELECT COUNT(*) FROM challenges) AS challenges,
      (SELECT COUNT(*) FROM challenges WHERE status = 'published') AS publishedChallenges,
      (SELECT COUNT(*) FROM candidate_sessions WHERE status = 'in_progress') AS ongoingAssessments,
      (SELECT COUNT(*) FROM candidate_sessions WHERE status = 'submitted') AS completedAssessments,
      (SELECT COALESCE(SUM(tokens_used), 0) FROM candidate_sessions) AS totalTokens,
      (SELECT COUNT(*) FROM scorecards WHERE evidence_json != '{}') AS scorecards
  `).get();
  const score = db.prepare(`
    SELECT AVG(prompt_quality + prompt_improvement + test_cases + debug_test_cases) AS averageScore
    FROM scorecards WHERE evidence_json != '{}'
  `).get();
  response.json({ ...counts, averageScore: Math.round(score.averageScore ?? 0) });
});

function adminChallengeDetails(id) {
  const challenge = db.prepare(`
    SELECT id, title, statement, difficulty, languages_json AS languagesJson, language,
      function_name AS functionName, time_limit_minutes AS timeLimitMinutes, token_budget AS tokenBudget,
      rubric_json AS rubricJson, bug_injection_json AS bugInjectionJson, status
    FROM challenges WHERE id = ?
  `).get(id);
  if (!challenge) return null;
  challenge.languages = JSON.parse(challenge.languagesJson);
  challenge.rubric = JSON.parse(challenge.rubricJson);
  challenge.bugInjection = JSON.parse(challenge.bugInjectionJson || "{}");
  challenge.tests = db.prepare(`
    SELECT id, name, input_json AS input, expected_json AS expected, visibility, weight
    FROM test_cases WHERE challenge_id = ? ORDER BY rowid
  `).all(id).map((test) => ({ ...test, input: JSON.parse(test.input), expected: JSON.parse(test.expected) }));
  delete challenge.languagesJson;
  delete challenge.rubricJson;
  delete challenge.bugInjectionJson;
  return challenge;
}

app.get("/api/admin/challenges", ...requireAdmin, (_request, response) => {
  const rows = db.prepare("SELECT id FROM challenges ORDER BY created_at DESC").all();
  response.json({ challenges: rows.map((row) => adminChallengeDetails(row.id)) });
});

app.post("/api/admin/challenges", ...requireAdmin, (request, response, next) => {
  try {
    const challenge = validateChallenge(request.body);
    const id = randomUUID();
    db.exec("BEGIN");
    try {
      db.prepare(`
          INSERT INTO challenges (id, title, statement, language, function_name, difficulty, languages_json, time_limit_minutes, token_budget, rubric_json, bug_injection_json, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, challenge.title, challenge.statement, challenge.languages[0], challenge.functionName, challenge.difficulty, JSON.stringify(challenge.languages), challenge.timeLimitMinutes, challenge.tokenBudget, JSON.stringify(challenge.rubric), JSON.stringify(challenge.bugInjection), challenge.status);
      const insertTest = db.prepare(`
        INSERT INTO test_cases (id, challenge_id, name, input_json, expected_json, visibility, weight)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const test of challenge.tests) {
        insertTest.run(test.id, id, test.name, JSON.stringify(test.input), JSON.stringify(test.expected), test.visibility, test.weight);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return response.status(201).json({ challenge: adminChallengeDetails(id) });
  } catch (error) {
    return next(error);
  }
});

app.put("/api/admin/challenges/:challengeId", ...requireAdmin, (request, response, next) => {
  try {
    const challenge = validateChallenge(request.body);
    const id = request.params.challengeId;
    if (!db.prepare("SELECT id FROM challenges WHERE id = ?").get(id)) return response.status(404).json({ error: "Challenge not found." });
    db.exec("BEGIN");
    try {
      db.prepare(`
        UPDATE challenges SET title = ?, statement = ?, language = ?, function_name = ?, difficulty = ?, languages_json = ?,
          time_limit_minutes = ?, token_budget = ?, rubric_json = ?, bug_injection_json = ?, status = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(challenge.title, challenge.statement, challenge.languages[0], challenge.functionName, challenge.difficulty, JSON.stringify(challenge.languages), challenge.timeLimitMinutes, challenge.tokenBudget, JSON.stringify(challenge.rubric), JSON.stringify(challenge.bugInjection), challenge.status, id);
      db.prepare("DELETE FROM test_cases WHERE challenge_id = ?").run(id);
      const insertTest = db.prepare(`
        INSERT INTO test_cases (id, challenge_id, name, input_json, expected_json, visibility, weight)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const test of challenge.tests) {
        insertTest.run(test.id, id, test.name, JSON.stringify(test.input), JSON.stringify(test.expected), test.visibility, test.weight);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return response.json({ challenge: adminChallengeDetails(id) });
  } catch (error) {
    return next(error);
  }
});

app.delete("/api/admin/challenges/:challengeId", ...requireAdmin, (request, response) => {
  const challengeId = request.params.challengeId;
  const sessionCount = db.prepare("SELECT COUNT(*) AS count FROM candidate_sessions WHERE challenge_id = ?").get(challengeId).count;
  if (sessionCount > 0) return response.status(409).json({ error: "Challenges with assessment history cannot be deleted. Close the challenge instead." });
  const result = db.prepare("DELETE FROM challenges WHERE id = ?").run(challengeId);
  if (result.changes === 0) return response.status(404).json({ error: "Challenge not found." });
  return response.status(204).end();
});

app.get("/api/admin/users", ...requireAdmin, (_request, response) => {
  const accounts = db.prepare(`
    SELECT u.id, u.name, u.email, u.role, u.is_active AS isActive, u.created_at AS createdAt,
      COUNT(DISTINCT s.id) AS assessmentCount,
      COUNT(DISTINCT CASE WHEN s.status = 'in_progress' THEN s.id END) AS ongoingAssessments,
      COALESCE(SUM(s.tokens_used), 0) AS tokensUsed
    FROM users u
    LEFT JOIN candidate_sessions s ON s.user_id = u.id
    GROUP BY u.id
    ORDER BY CASE u.role WHEN 'admin' THEN 0 ELSE 1 END, u.created_at DESC
  `).all();
  response.json({ accounts });
});

app.post("/api/admin/candidates", ...requireAdmin, async (request, response, next) => {
  const name = typeof request.body?.name === "string" ? request.body.name.trim() : "";
  const email = typeof request.body?.email === "string" ? request.body.email.trim().toLowerCase() : "";
  const password = typeof request.body?.password === "string" ? request.body.password : "";
  if (name.length < 2 || name.length > 80) return response.status(400).json({ error: "Name must be between 2 and 80 characters." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return response.status(400).json({ error: "Enter a valid email address." });
  if (password.length < 8 || password.length > 128) return response.status(400).json({ error: "Password must be between 8 and 128 characters." });
  try {
    const id = randomUUID();
    const passwordHash = await hashPassword(password);
    db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, 'candidate')")
      .run(id, name, email, passwordHash);
    return response.status(201).json({ candidate: { id, name, email, role: "candidate", isActive: 1 } });
  } catch (error) {
    if (error.code === "ERR_SQLITE_CONSTRAINT_UNIQUE" || error.code === "SQLITE_CONSTRAINT_UNIQUE" || (error instanceof Error && error.message.includes("UNIQUE constraint failed: users.email"))) {
      return response.status(409).json({ error: "An account with this email already exists." });
    }
    return next(error);
  }
});

app.patch("/api/admin/users/:userId/active", ...requireAdmin, (request, response) => {
  const isActive = request.body?.isActive;
  if (typeof isActive !== "boolean") return response.status(400).json({ error: "isActive must be a boolean." });
  const account = db.prepare("SELECT id, role, is_active AS isActive FROM users WHERE id = ?")
    .get(request.params.userId);
  if (!account) return response.status(404).json({ error: "User account not found." });
  if (!isActive && account.id === request.user.id) return response.status(400).json({ error: "You cannot deactivate your own account." });
  if (!isActive && account.role === "admin" && account.isActive) {
    const activeAdmins = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND is_active = 1").get().count;
    if (activeAdmins <= 1) return response.status(409).json({ error: "The last active administrator cannot be deactivated." });
  }
  db.prepare("UPDATE users SET is_active = ? WHERE id = ?").run(isActive ? 1 : 0, account.id);
  if (!isActive) db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(account.id);
  return response.json({ updated: true, isActive });
});

app.patch("/api/admin/users/:userId/role", ...requireAdmin, (request, response) => {
  const role = request.body?.role;
  if (role !== "admin" && role !== "candidate") return response.status(400).json({ error: "Role must be admin or candidate." });
  const account = db.prepare("SELECT id, role, is_active AS isActive FROM users WHERE id = ?")
    .get(request.params.userId);
  if (!account) return response.status(404).json({ error: "User account not found." });
  if (account.id === request.user.id) return response.status(400).json({ error: "You cannot change your own role." });
  if (account.role === role) return response.json({ updated: false, role });
  if (account.role === "admin" && role === "candidate" && account.isActive) {
    const activeAdmins = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND is_active = 1").get().count;
    if (activeAdmins <= 1) return response.status(409).json({ error: "The last active administrator cannot be changed to a candidate." });
  }
  db.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, account.id);
  db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(account.id);
  return response.json({ updated: true, role });
});

app.get("/api/admin/assessments", ...requireAdmin, (_request, response) => {
  const assessments = db.prepare(`
    SELECT s.id, s.candidate_name AS candidateName, u.email, s.challenge_id AS challengeId,
      c.title AS challengeTitle, c.statement AS challengeStatement, s.status,
      s.started_at AS startedAt, s.submitted_at AS submittedAt, s.updated_at AS updatedAt,
      s.tokens_used AS tokensUsed, c.token_budget AS tokenBudget, s.code,
      s.bug_injected AS bugInjected, s.debug_attempts AS debugAttempts,
      sc.prompt_quality AS promptQuality, sc.prompt_improvement AS promptImprovement,
      sc.test_cases AS testCases, sc.debug_test_cases AS debugTestCases,
      sc.admin_feedback AS feedback, sc.evidence_json AS evidenceJson
    FROM candidate_sessions s
    JOIN users u ON u.id = s.user_id
    JOIN challenges c ON c.id = s.challenge_id
    LEFT JOIN scorecards sc ON sc.session_id = s.id
    ORDER BY s.started_at DESC
  `).all().map((assessment) => {
    const { evidenceJson, ...details } = assessment;
    const hasScore = evidenceJson != null && evidenceJson !== "{}";
    return {
      ...details,
      totalScore: hasScore ? assessment.promptQuality + assessment.promptImprovement + assessment.testCases + assessment.debugTestCases : null,
      prompts: db.prepare("SELECT prompt, response, tokens_used AS tokensUsed, context_turn_count AS contextTurnCount, created_at AS createdAt FROM prompt_turns WHERE session_id = ? ORDER BY id").all(assessment.id),
      revisions: db.prepare("SELECT code, revision_type AS revisionType, created_at AS createdAt FROM code_revisions WHERE session_id = ? ORDER BY id").all(assessment.id),
      testRuns: db.prepare("SELECT phase, status, results_json AS resultsJson, created_at AS createdAt FROM test_runs WHERE session_id = ? ORDER BY created_at, rowid").all(assessment.id).map((run) => ({ ...run, results: JSON.parse(run.resultsJson) })),
    };
  });
  response.json({ assessments });
});

app.put("/api/admin/assessments/:sessionId/feedback", ...requireAdmin, (request, response) => {
  const feedback = typeof request.body?.feedback === "string" ? request.body.feedback.trim() : null;
  if (feedback === null || !feedback || feedback.length > 4000) return response.status(400).json({ error: "Feedback must contain text and be 4,000 characters or fewer." });
  const assessment = db.prepare("SELECT id FROM candidate_sessions WHERE id = ?").get(request.params.sessionId);
  if (!assessment) return response.status(404).json({ error: "Assessment not found." });
  db.prepare(`
    INSERT INTO scorecards (id, session_id, admin_feedback)
    VALUES (?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET admin_feedback = excluded.admin_feedback
  `).run(randomUUID(), assessment.id, feedback);
  return response.json({ saved: true });
});

app.put("/api/admin/assessments/:sessionId/score", ...requireAdmin, (request, response) => {
  const score = request.body?.score;
  const fields = ["promptQuality", "promptImprovement", "testCases", "debugTestCases"];
  const maxima = { promptQuality: 40, promptImprovement: 10, testCases: 30, debugTestCases: 20 };
  if (!score || fields.some((field) => !Number.isFinite(score[field]) || score[field] < 0 || score[field] > maxima[field])) {
    return response.status(400).json({ error: "Provide valid rubric scores within 40, 10, 30, and 20 point limits." });
  }
  const sessionId = request.params.sessionId;
  if (!db.prepare("SELECT id FROM candidate_sessions WHERE id = ?").get(sessionId)) return response.status(404).json({ error: "Assessment not found." });
  const id = randomUUID();
  db.prepare(`
    INSERT INTO scorecards (id, session_id, prompt_quality, prompt_improvement, test_cases, debug_test_cases, evidence_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      prompt_quality = excluded.prompt_quality,
      prompt_improvement = excluded.prompt_improvement,
      test_cases = excluded.test_cases,
      debug_test_cases = excluded.debug_test_cases,
      evidence_json = excluded.evidence_json
  `).run(id, sessionId, score.promptQuality, score.promptImprovement, score.testCases, score.debugTestCases, JSON.stringify({ adminReviewed: true, total: fields.reduce((sum, field) => sum + score[field], 0) }));
  return response.json({ saved: true, total: fields.reduce((sum, field) => sum + score[field], 0) });
});

app.get("/api/admin/analytics", ...requireAdmin, (_request, response) => {
  const tokensByCandidate = db.prepare(`
    SELECT u.name, u.email, COALESCE(SUM(s.tokens_used), 0) AS tokensUsed,
      COUNT(s.id) AS assessments
    FROM users u LEFT JOIN candidate_sessions s ON s.user_id = u.id
    WHERE u.role = 'candidate'
    GROUP BY u.id ORDER BY tokensUsed DESC
  `).all();
  const testAnalytics = db.prepare(`
    SELECT SUM(CASE WHEN status = 'passed' THEN 1 ELSE 0 END) AS passedRuns,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedRuns,
      COUNT(*) AS totalRuns
    FROM test_runs
  `).get();
  response.json({ tokensByCandidate, testAnalytics });
});

app.get("/api/admin/reports.xlsx", ...requireAdmin, (_request, response) => {
  const rows = db.prepare(`
    SELECT u.name AS Candidate, u.email AS Email,
      CASE WHEN u.email LIKE '%@craftloop.demo' THEN 'Synthetic demo' ELSE 'Candidate' END AS RecordType,
      c.title AS Challenge,
      s.status AS Status, s.tokens_used AS TokensUsed, c.token_budget AS TokenBudget,
      CASE WHEN sc.evidence_json IS NOT NULL AND sc.evidence_json != '{}' THEN sc.prompt_quality END AS PromptQuality40,
      CASE WHEN sc.evidence_json IS NOT NULL AND sc.evidence_json != '{}' THEN sc.prompt_improvement END AS PromptImprovement10,
      CASE WHEN sc.evidence_json IS NOT NULL AND sc.evidence_json != '{}' THEN sc.test_cases END AS TestCases30,
      CASE WHEN sc.evidence_json IS NOT NULL AND sc.evidence_json != '{}' THEN sc.debug_test_cases END AS DebugTestCases20,
      CASE WHEN sc.evidence_json IS NOT NULL AND sc.evidence_json != '{}' THEN
        sc.prompt_quality + sc.prompt_improvement + sc.test_cases + sc.debug_test_cases
      END AS TotalScore100,
      sc.admin_feedback AS AdminFeedback, s.started_at AS StartedAt, s.submitted_at AS SubmittedAt
    FROM candidate_sessions s
    JOIN users u ON u.id = s.user_id
    JOIN challenges c ON c.id = s.challenge_id
    LEFT JOIN scorecards sc ON sc.session_id = s.id
    ORDER BY TotalScore100 DESC, s.tokens_used ASC
  `).all();
  const scoreHeaders = Object.keys(rows[0] ?? {
    Candidate: "", Email: "", RecordType: "", Challenge: "", Status: "", TokensUsed: "", TokenBudget: "",
    PromptQuality40: "", PromptImprovement10: "", TestCases30: "", DebugTestCases20: "",
    TotalScore100: "", AdminFeedback: "", StartedAt: "", SubmittedAt: "",
  });
  const tokens = db.prepare(`
    SELECT u.name AS Candidate, u.email AS Email,
      CASE WHEN u.email LIKE '%@craftloop.demo' THEN 'Synthetic demo' ELSE 'Candidate' END AS RecordType,
      SUM(s.tokens_used) AS TokensUsed,
      COUNT(s.id) AS Assessments
    FROM users u LEFT JOIN candidate_sessions s ON s.user_id = u.id
    WHERE u.role = 'candidate' GROUP BY u.id ORDER BY TokensUsed DESC
  `).all();
  const tokenHeaders = Object.keys(tokens[0] ?? { Candidate: "", Email: "", RecordType: "", TokensUsed: "", Assessments: "" });
  const output = makeExcelWorkbook([
    { name: "Assessment scorecards", headers: scoreHeaders, rows },
    { name: "Token analytics", headers: tokenHeaders, rows: tokens },
  ]);
  response.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  response.setHeader("Content-Disposition", 'attachment; filename="code-master-assessment-report.xlsx"');
  return response.send(output);
});

app.use((error, _request, response, _next) => {
  if (error?.status && error.status < 500) return response.status(error.status).json({ error: error.message });
  console.error(error);
  return response.status(500).json({ error: "An unexpected server error occurred." });
});

await seedDemoAccounts();
const server = app.listen(port, () => console.log(`Assessment API listening on http://localhost:${port}`));

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
