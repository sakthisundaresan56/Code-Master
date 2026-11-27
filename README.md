# CODE MASTER — AI-Assisted Coding Assessment

A Node.js + React starter for running coding assessments that measure coding outcomes, AI prompting, debugging, and token efficiency.

## Stack

- React, TypeScript, and Vite for the web client
- Node.js and Express for the API
- SQLite for the SQL database, using Node's built-in `node:sqlite` module (Node.js 22.5+)

SQLite keeps the demo self-contained. The schema is kept in SQL migration files so the persistence layer can be moved to PostgreSQL if needed.

## Run locally

1. Install Node.js 22.5 or later.
2. From the project root, run `npm install`.
3. Run `npm run dev`.
4. Open the Vite URL printed in the terminal (normally `http://localhost:5173`).

The API listens on port 3001 by default. The database and seeded challenge are created on first start. Set `PORT` or `DATABASE_PATH` in your environment to override the defaults.

## Current starter scope

- Admin and Candidate roles only; candidate sign-up cannot select or escalate roles
- Scrypt password hashes, HTTP-only server-side session cookies, logout, and Admin-only API authorization
- Admin console for challenge setup/publication, candidate accounts and role management, session monitoring, score review, token analytics, and Excel export
- Published challenges are shared with all active candidate accounts; challenge edits apply globally
- Candidate dashboard, shared challenge workspace, prompt history, code autosave/revisions, timer, token budget, results, and profile
- Hint-focused assistant that tailors clues to the candidate's question and assessment phase, with estimated token accounting and concise recent-turn context
- Public and hidden JavaScript test execution in a restricted child process
- Automatic reproducible bug injection after the first complete passing run, followed by debug scoring and a required passing debug run before submission
- Weighted test/debug rubric evidence; candidate responses contain public case details and only aggregate hidden-test results, while Admin review retains full results

## Evaluation workflow

1. An Admin configures and publishes a JavaScript challenge with public/hidden JSON test cases, rubric weights totaling 100, a function name, and a literal find/replace bug transform.
2. The Candidate edits the solution and runs all configured tests. The first complete pass saves the baseline, records test-case points, and injects the configured bug into the editor.
3. The Candidate repairs the injected code and reruns the tests. A passing debug run records debug points; only that exact tested code version can be submitted.
4. Admins can review initial/debug runs, including hidden-case details, prompt history, code revisions, rubric breakdown, and feedback.

The included demo challenge is **Sum of Even Numbers** and runs JavaScript. The runner invokes a separate Node process with the Node permission model, a memory limit, VM code-generation restrictions, per-test timeouts, and a process timeout. This is defense-in-depth for a local demonstration, **not a hardened OS sandbox**: Node's VM/permission features are not a security boundary for hostile code. Do not execute untrusted candidate code in a public or production deployment without container/OS-level filesystem and network isolation.

## Demo accounts (synthetic)

The API seeds these accounts on startup; there are no Evaluator accounts or role.

| Role | Email | Password |
|---|---|---|
| Admin | `admin@craftloop.demo` | `AdminDemo2026!` |
| Candidate 1 | `candidate1@craftloop.demo` | `CandidateDemo2026!` |
| Candidate 2 | `candidate2@craftloop.demo` | `CandidateDemo2026!` |
| Candidate 3 | `candidate3@craftloop.demo` | `CandidateDemo2026!` |
| Candidate 4 | `candidate4@craftloop.demo` | `CandidateDemo2026!` |
| Candidate 5 | `candidate5@craftloop.demo` | `CandidateDemo2026!` |

These are synthetic local-demo credentials. Change/remove them before deployment. Sign-up creates Candidate accounts only; Admins can create accounts and change account roles from the admin console. Role changes are saved in SQLite and revoke the affected account's sessions so the user must sign in again. Published challenges are available to all active candidates. Passwords are stored as salted scrypt hashes, never as plain text. Cookies are HTTP-only and SameSite; production requires HTTPS for the Secure cookie flag.

## Demo limitations

- The AI assistant is a deterministic, question-aware hint adapter, not a live model integration; it avoids writing complete solutions and token counts are estimates.
- The built-in isolated runner supports JavaScript only. The VM/Node permission model is not a production sandbox; deploy container/OS-level restrictions before accepting hostile candidate code.
- Prompt-quality scores are deterministic rubric heuristics and should be calibrated before real hiring decisions.
- Synthetic prompt/test records in demo scorecards are illustrative and are not evidence of actual code execution.

## Project layout

```text
client/                 React application
server/                 Express API and SQLite data access
server/migrations/      Versioned SQL migrations
```
