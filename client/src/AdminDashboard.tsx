import { useEffect, useMemo, useState } from "react";
import {
  ArrowDownToLine,
  ArrowRight,
  BarChart3,
  BookOpen,
  Check,
  ChevronDown,
  ClipboardList,
  Code2,
  FilePlus2,
  Gauge,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  MessageSquareText,
  Pencil,
  Plus,
  Search,
  Users,
  X,
} from "lucide-react";
import BrandIdentity from "./BrandIdentity";

type User = { id: string; name: string; email: string; role: "admin" | "candidate" };
type Challenge = {
  id: string; title: string; statement: string; difficulty: string; languages: string[];
  functionName: string;
  timeLimitMinutes: number; tokenBudget: number; status: string;
  bugInjection: { find: string; replace: string; description: string };
  rubric: { promptQuality: number; promptImprovement: number; testCases: number; debugTestCases: number };
  tests: Array<{ id?: string; name: string; input: unknown; expected: unknown; visibility: string; weight: number }>;
};
type Account = {
  id: string; name: string; email: string; role: "admin" | "candidate"; isActive: number;
  assessmentCount: number; ongoingAssessments: number; tokensUsed: number;
};
type Assessment = {
  id: string; candidateName: string; email: string; challengeTitle: string; challengeStatement?: string; status: string;
  startedAt: string; submittedAt?: string; updatedAt?: string; tokensUsed: number; tokenBudget: number;
  code: string; bugInjected: number; debugAttempts: number; totalScore: number | null;
  promptQuality?: number; promptImprovement?: number; testCases?: number; debugTestCases?: number;
  feedback?: string;
  prompts: Array<{ prompt: string; response: string; tokensUsed: number; contextTurnCount?: number; createdAt?: string }>;
  revisions: Array<{ code: string; revisionType: string; createdAt: string }>;
  testRuns: Array<{ phase: string; status: string; createdAt?: string; results: Array<{
    id?: string; name: string; visibility: string; passed: boolean; input?: unknown;
    expected?: unknown; actual?: unknown; error?: string; weight?: number;
  }> }>;
};
type Overview = {
  activeCandidates: number; challenges: number; publishedChallenges: number;
  ongoingAssessments: number; completedAssessments: number; totalTokens: number;
  scorecards: number; averageScore: number;
};
type ScoreFields = { promptQuality: number; promptImprovement: number; testCases: number; debugTestCases: number };

const navigation = [
  { id: "Dashboard", icon: LayoutDashboard },
  { id: "Challenge Management", icon: Code2 },
  { id: "Candidate Management", icon: Users },
  { id: "Assessment Monitoring", icon: ClipboardList },
  { id: "Evaluation & Scorecards", icon: BookOpen },
  { id: "Token Analytics", icon: Gauge },
  { id: "Reports & Excel Export", icon: BarChart3 },
];
const rubricDefaults = { promptQuality: 40, promptImprovement: 10, testCases: 30, debugTestCases: 20 };
const initialTests = [
  { name: "Basic even values", input: [1, 2, 3, 4], expected: 6, visibility: "public", weight: 2 },
  { name: "Empty array", input: [], expected: 0, visibility: "public", weight: 1 },
  { name: "Negative values", input: [-4, -3, 0, 7], expected: -4, visibility: "hidden", weight: 2 },
  { name: "No even values", input: [1, 3, 5], expected: 0, visibility: "hidden", weight: 1 },
];
const blankChallenge = (): Omit<Challenge, "id"> => ({
  title: "", statement: "", difficulty: "beginner", languages: ["javascript"],
  functionName: "",
  timeLimitMinutes: 35, tokenBudget: 6000, status: "draft", rubric: { ...rubricDefaults }, tests: initialTests,
  bugInjection: {
    find: "number % 2 === 0",
    replace: "number % 2 !== 0",
    description: "The even-number check has been inverted. Restore the parity condition and rerun the tests.",
  },
});

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error ?? `Request failed (${response.status}).`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("en-US").format(value ?? 0);
}

function latestTestRun(assessment: Assessment, phase?: "initial" | "debug") {
  const runs = phase ? assessment.testRuns.filter((run) => run.phase === phase) : assessment.testRuns;
  return runs[runs.length - 1];
}

function testRunCounts(run?: Assessment["testRuns"][number]) {
  const results = run?.results ?? [];
  return { passed: results.filter((result) => result.passed).length, total: results.length };
}

function formatDateTime(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function formatTestValue(value: unknown) {
  if (value === undefined) return "—";
  if (typeof value === "string") return value;
  return JSON.stringify(value) ?? String(value);
}

function sessionDuration(assessment: Assessment) {
  const started = Date.parse(assessment.startedAt);
  const ended = Date.parse(assessment.submittedAt ?? (assessment.status === "in_progress" ? new Date().toISOString() : assessment.updatedAt ?? assessment.startedAt));
  if (!Number.isFinite(started) || !Number.isFinite(ended)) return "—";
  const totalMinutes = Math.floor(Math.max(0, ended - started) / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours ? `${hours}h ` : ""}${minutes}m${assessment.status === "in_progress" ? " · live" : ""}`;
}

export default function AdminDashboard({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [page, setPage] = useState("Dashboard");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [challenges, setChallenges] = useState<Challenge[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [assessments, setAssessments] = useState<Assessment[]>([]);
  const [tokenRows, setTokenRows] = useState<Array<{ name: string; email: string; tokensUsed: number; assessments: number }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Challenge | null>(null);
  const [expandedAssessment, setExpandedAssessment] = useState("");
  const [feedbackDrafts, setFeedbackDrafts] = useState<Record<string, string>>({});
  const [scoreDrafts, setScoreDrafts] = useState<Record<string, ScoreFields>>({});

  async function loadData() {
    setLoading(true);
    setError("");
    try {
      const [overviewBody, challengeBody, accountBody, assessmentBody, analyticsBody] = await Promise.all([
        api<Overview>("/api/admin/overview"),
        api<{ challenges: Challenge[] }>("/api/admin/challenges"),
        api<{ accounts: Account[] }>("/api/admin/users"),
        api<{ assessments: Assessment[] }>("/api/admin/assessments"),
        api<{ tokensByCandidate: Array<{ name: string; email: string; tokensUsed: number; assessments: number }> }>("/api/admin/analytics"),
      ]);
      setOverview(overviewBody);
      setChallenges(challengeBody.challenges);
      setAccounts(accountBody.accounts);
      setAssessments(assessmentBody.assessments);
      setTokenRows(analyticsBody.tokensByCandidate);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load the admin dashboard.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void loadData(); }, []);

  const filteredAssessments = useMemo(() => assessments.filter((assessment) =>
    `${assessment.candidateName} ${assessment.email} ${assessment.challengeTitle}`.toLowerCase().includes(query.toLowerCase()),
  ), [assessments, query]);

  async function saveChallenge(challenge: Challenge | Omit<Challenge, "id">) {
    const isEdit = "id" in challenge;
    const url = isEdit ? `/api/admin/challenges/${challenge.id}` : "/api/admin/challenges";
    try {
      await api(url, {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...challenge,
          rubric: challenge.rubric,
          tests: challenge.tests.map((test) => ({
            ...test,
            input: typeof test.input === "string" ? JSON.parse(test.input) : test.input,
            expected: typeof test.expected === "string" ? JSON.parse(test.expected) : test.expected,
          })),
        }),
      });
      setEditing(null);
      setNotice(isEdit ? "Challenge updated." : "Challenge created.");
      await loadData();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save challenge.");
    }
  }

  async function deleteChallenge(challenge: Challenge) {
    if (!window.confirm(`Delete "${challenge.title}"? Challenges with assessment history cannot be deleted.`)) return;
    try {
      await api(`/api/admin/challenges/${challenge.id}`, { method: "DELETE" });
      setNotice("Challenge deleted.");
      await loadData();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete challenge.");
    }
  }

  async function createCandidate(values: { name: string; email: string; password: string }) {
    try {
      await api("/api/admin/candidates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      setNotice("Candidate account created.");
      await loadData();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create candidate.");
    }
  }

  async function toggleAccount(account: Account) {
    if (account.id === user.id) {
      setError("You cannot deactivate your own account.");
      return;
    }
    try {
      await api(`/api/admin/users/${account.id}/active`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !account.isActive }),
      });
      setNotice(`${account.name} ${account.isActive ? "deactivated" : "activated"}.`);
      await loadData();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update account.");
    }
  }

  async function changeAccountRole(account: Account) {
    if (account.id === user.id) return;
    const role = account.role === "admin" ? "candidate" : "admin";
    const roleName = role === "admin" ? "administrator" : "candidate";
    if (!window.confirm(`Change ${account.name}'s role to ${roleName}? They will need to sign in again for the change to take effect.`)) return;
    try {
      await api(`/api/admin/users/${account.id}/role`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      });
      setNotice(`${account.name}'s role was changed to ${roleName}. The account change is saved; they must sign in again.`);
      await loadData();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not change account role.");
    }
  }

  async function saveScore(assessment: Assessment) {
    const current = scoreDrafts[assessment.id] ?? {
      promptQuality: assessment.promptQuality ?? 0,
      promptImprovement: assessment.promptImprovement ?? 0,
      testCases: assessment.testCases ?? 0,
      debugTestCases: assessment.debugTestCases ?? 0,
    };
    try {
      await api(`/api/admin/assessments/${assessment.id}/score`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ score: current }),
      });
      setExpandedAssessment("");
      setNotice("Rubric score saved.");
      await loadData();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save score.");
    }
  }

  async function saveFeedback(assessment: Assessment) {
    try {
      await api(`/api/admin/assessments/${assessment.id}/feedback`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feedback: feedbackDrafts[assessment.id] ?? assessment.feedback ?? "" }),
      });
      setExpandedAssessment("");
      setNotice("Admin feedback saved.");
      await loadData();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save feedback.");
    }
  }

  return (
    <div className="admin-shell">
      <aside className="admin-sidebar">
        <a className="brand" href="#" onClick={(event) => event.preventDefault()}>
          <BrandIdentity />
        </a>
        <div className="admin-workspace-label">ADMIN CONSOLE</div>
        <nav className="admin-nav" aria-label="Admin navigation">
          {navigation.map(({ id, icon: Icon }) => (
            <button key={id} aria-label={id} title={id} className={page === id ? "admin-nav-item active" : "admin-nav-item"} onClick={() => { setPage(id); setError(""); setNotice(""); setEditing(null); }}>
              <Icon size={16} /><span>{id}</span>
            </button>
          ))}
        </nav>
        <div className="admin-sidebar-foot">
          <div className="admin-user-row"><div className="avatar avatar-small">{user.name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</div><div><strong>{user.name}</strong><span>Administrator</span></div></div>
          <button className="admin-logout" onClick={onSignOut}><LogOut size={15} /> Sign out</button>
        </div>
      </aside>
      <main className="admin-main">
        <header className="admin-topbar">
          <div><span className="admin-crumb">Admin /</span> <strong>{page}</strong></div>
        </header>
        <div className="admin-content">
          <div className="admin-page-heading">
            <div><div className="eyebrow"><span className="eyebrow-dot" /> PLATFORM ADMINISTRATION</div><h1>{page}</h1><p>{pageDescription(page)}</p></div>
          </div>
          {error && <div className="admin-alert admin-alert-error"><X size={15} />{error}</div>}
          {notice && <div className="admin-alert admin-alert-success"><Check size={15} />{notice}<button onClick={() => setNotice("")}><X size={14} /></button></div>}
          {loading && !overview ? <div className="admin-loading"><LoaderCircle className="spin" /> Loading platform data…</div> : (
            <>
              {page === "Dashboard" && <DashboardPage overview={overview} assessments={assessments} setPage={setPage} />}
              {page === "Challenge Management" && (
                editing ? <ChallengeForm initial={editing} onCancel={() => setEditing(null)} onSave={saveChallenge} />
                  : <ChallengesPage challenges={challenges} onCreate={() => setEditing(blankChallenge() as Challenge)} onEdit={setEditing} onDelete={deleteChallenge} />
              )}
              {page === "Candidate Management" && <CandidatesPage accounts={accounts} currentUserId={user.id} publishedChallengeCount={challenges.filter((challenge) => challenge.status === "published").length} onCreate={createCandidate} onToggle={toggleAccount} onRoleChange={changeAccountRole} />}
              {page === "Assessment Monitoring" && <AssessmentsPage assessments={filteredAssessments} query={query} setQuery={setQuery} onExpand={setExpandedAssessment} expanded={expandedAssessment} feedbackDrafts={feedbackDrafts} setFeedbackDrafts={setFeedbackDrafts} onSaveFeedback={saveFeedback} scoreDrafts={scoreDrafts} setScoreDrafts={setScoreDrafts} onSaveScore={saveScore} />}
              {page === "Evaluation & Scorecards" && <AssessmentsPage assessments={filteredAssessments} query={query} setQuery={setQuery} onExpand={setExpandedAssessment} expanded={expandedAssessment} feedbackDrafts={feedbackDrafts} setFeedbackDrafts={setFeedbackDrafts} onSaveFeedback={saveFeedback} scoreDrafts={scoreDrafts} setScoreDrafts={setScoreDrafts} onSaveScore={saveScore} evaluation />}
              {page === "Token Analytics" && <TokenAnalytics rows={tokenRows} assessments={assessments} />}
              {page === "Reports & Excel Export" && <ReportsPage overview={overview} assessments={assessments} />}
            </>
          )}
          <footer className="admin-footer"><span>CODE MASTER Assessment Platform</span><span>Admin controls and synthetic demo records</span></footer>
        </div>
      </main>
    </div>
  );
}

function pageDescription(page: string) {
  const descriptions: Record<string, string> = {
    Dashboard: "Candidates, assessments, scores, and AI usage at a glance.",
    "Challenge Management": "Manage challenge statements, tests, budgets, and scoring.",
    "Candidate Management": "Create accounts, manage access roles, and control shared challenge availability.",
    "Assessment Monitoring": "Review active and completed sessions, prompts, revisions, test activity, and token use.",
    "Evaluation & Scorecards": "Review evidence, rubric breakdowns, and add administrative feedback.",
    "Token Analytics": "Compare candidate token consumption with assessment activity.",
    "Reports & Excel Export": "Assessment completion, scoring, and token reports.",
  };
  return descriptions[page] ?? "";
}

function DashboardPage({ overview, assessments, setPage }: { overview: Overview | null; assessments: Assessment[]; setPage: (page: string) => void }) {
  const pendingReviews = assessments.filter((assessment) => assessment.status === "submitted" && assessment.totalScore === null).length;
  const scoredAssessments = assessments.filter((assessment) => assessment.totalScore !== null).length;
  const cards = [
    { label: "Active candidates", value: formatNumber(overview?.activeCandidates ?? 0), detail: "Enabled accounts", icon: Users, tone: "purple" },
    { label: "Published challenges", value: formatNumber(overview?.publishedChallenges ?? 0), detail: `${formatNumber(overview?.challenges ?? 0)} configured total`, icon: Code2, tone: "green" },
    { label: "In progress", value: formatNumber(overview?.ongoingAssessments ?? 0), detail: "Live assessments", icon: ClipboardList, tone: "blue" },
    { label: "Completed", value: formatNumber(overview?.completedAssessments ?? 0), detail: "Submitted assessments", icon: Check, tone: "orange" },
    { label: "Average score", value: `${overview?.averageScore ?? 0}/100`, detail: `${formatNumber(scoredAssessments)} scored sessions`, icon: BarChart3, tone: "green" },
    { label: "AI tokens used", value: formatNumber(overview?.totalTokens ?? 0), detail: "Across all sessions", icon: Gauge, tone: "purple" },
  ];
  return (
    <>
      <div className="admin-stat-grid">{cards.map(({ label, value, detail, icon: Icon, tone }) => <article className="admin-stat-card" key={label}><div className={`admin-stat-icon ${tone}`}><Icon size={18} /></div><div><span>{label}</span><strong>{value}</strong><small>{detail}</small></div></article>)}</div>
      <section className="admin-panel">
        <div className="admin-panel-heading"><div><h2>Recent assessments</h2><p>{assessments.length} sessions · {pendingReviews} awaiting review</p></div><div className="admin-dashboard-links">{pendingReviews > 0 && <button className="admin-review-link" onClick={() => setPage("Evaluation & Scorecards")}><span>{pendingReviews}</span> to review <ArrowRight size={13} /></button>}<button className="admin-text-link" onClick={() => setPage("Assessment Monitoring")}>All activity <ArrowRight size={14} /></button></div></div>
        <AssessmentTable assessments={assessments.slice(0, 6)} showActions={false} />
      </section>
    </>
  );
}

function ChallengesPage({ challenges, onCreate, onEdit, onDelete }: { challenges: Challenge[]; onCreate: () => void; onEdit: (challenge: Challenge) => void; onDelete: (challenge: Challenge) => void }) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "published" | "draft" | "closed">("all");
  const publishedCount = challenges.filter((challenge) => challenge.status === "published").length;
  const draftCount = challenges.filter((challenge) => challenge.status === "draft").length;
  const publicTestCount = challenges.reduce((count, challenge) => count + (challenge.tests?.filter((test) => test.visibility === "public").length ?? 0), 0);
  const hiddenTestCount = challenges.reduce((count, challenge) => count + (challenge.tests?.filter((test) => test.visibility === "hidden").length ?? 0), 0);
  const filteredChallenges = challenges.filter((challenge) => (
    (statusFilter === "all" || challenge.status === statusFilter)
    && `${challenge.title} ${challenge.statement}`.toLowerCase().includes(query.trim().toLowerCase())
  ));
  const filters = [
    { status: "all", label: "All", count: challenges.length },
    { status: "published", label: "Published", count: publishedCount },
    { status: "draft", label: "Drafts", count: draftCount },
    { status: "closed", label: "Closed", count: challenges.filter((challenge) => challenge.status === "closed").length },
  ] as const;
  const summaryCards = [
    { label: "Challenges", value: challenges.length, detail: "All statuses", icon: Code2, tone: "purple" },
    { label: "Published", value: publishedCount, detail: "Ready for assignment", icon: Check, tone: "green" },
    { label: "Drafts", value: draftCount, detail: "Not yet published", icon: FilePlus2, tone: "blue" },
    { label: "Test cases", value: publicTestCount + hiddenTestCount, detail: `${publicTestCount} public · ${hiddenTestCount} hidden`, icon: ClipboardList, tone: "orange" },
  ];

  return (
    <>
      <div className="admin-stat-grid admin-challenge-summary">{summaryCards.map(({ label, value, detail, icon: Icon, tone }) => <article className="admin-stat-card" key={label}><div className={`admin-stat-icon ${tone}`}><Icon size={18} /></div><div><span>{label}</span><strong>{formatNumber(value)}</strong><small>{detail}</small></div></article>)}</div>
      <section className="admin-panel admin-challenge-library">
        <div className="admin-panel-heading"><div><h2>Challenge library</h2><p>{challenges.length} configured challenge{challenges.length === 1 ? "" : "s"}</p></div><button className="admin-primary-button" onClick={onCreate}><Plus size={15} /> New challenge</button></div>
        <div className="admin-challenge-tools">
          <label className="admin-search admin-challenge-search"><Search size={15} /><input type="search" aria-label="Search challenges" placeholder="Search title or statement" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          <div className="admin-challenge-filters" role="group" aria-label="Filter challenges by status">
            {filters.map(({ status, label, count }) => <button key={status} type="button" className="admin-challenge-filter" aria-pressed={statusFilter === status} onClick={() => setStatusFilter(status)}>{label}<span>{count}</span></button>)}
          </div>
        </div>
        {!filteredChallenges.length ? <EmptyState text={challenges.length ? "No challenges match these filters." : "No challenges yet. Create the first one."} /> : (
          <div className="admin-challenge-grid">{filteredChallenges.map((challenge) => {
            const publicTests = challenge.tests?.filter((test) => test.visibility === "public").length ?? 0;
            const hiddenTests = challenge.tests?.filter((test) => test.visibility === "hidden").length ?? 0;
            return (
              <article className="admin-challenge-card" key={challenge.id}>
                <div className="admin-challenge-card-top"><span className={`admin-status ${challenge.status}`}>{challenge.status}</span><span>{challenge.difficulty}</span></div>
                <h3>{challenge.title}</h3>
                <p>{challenge.statement}</p>
                <div className="admin-card-meta"><span>{challenge.languages?.join(", ")}</span><span>{challenge.timeLimitMinutes} min</span><span>{formatNumber(challenge.tokenBudget)} tokens</span><span>{publicTests} public tests</span><span>{hiddenTests} hidden tests</span></div>
                <div className="admin-card-actions"><button onClick={() => onEdit(challenge)}><Pencil size={14} /> Edit / publish</button><button className="danger-text" onClick={() => onDelete(challenge)}><X size={14} /> Delete</button></div>
              </article>
            );
          })}</div>
        )}
      </section>
    </>
  );
}

function ChallengeForm({ initial, onCancel, onSave }: { initial: Challenge; onCancel: () => void; onSave: (challenge: Challenge) => void }) {
  const [form, setForm] = useState<Challenge>(JSON.parse(JSON.stringify(initial)) as Challenge);
  const [testsText, setTestsText] = useState(JSON.stringify(initial.tests?.length ? initial.tests : initialTests, null, 2));
  const [formError, setFormError] = useState("");
  const setField = (field: keyof Challenge, value: unknown) => setForm((current) => ({ ...current, [field]: value }));

  return (
    <form className="admin-panel challenge-form" onSubmit={(event) => {
      event.preventDefault();
      try {
        const tests = JSON.parse(testsText) as Challenge["tests"];
        if (!Array.isArray(tests)) throw new Error("Test cases must be a JSON array.");
        setFormError("");
        onSave({ ...form, tests });
      } catch (caught) {
        setFormError(caught instanceof Error ? caught.message : "Test case JSON is invalid.");
      }
    }}>
      <div className="admin-panel-heading"><div><h2>{form.id ? "Edit challenge" : "Create challenge"}</h2><p>Scoring criteria must total exactly 100 points.</p></div><button type="button" className="admin-icon-button" onClick={onCancel} aria-label="Close form"><X size={17} /></button></div>
      <div className="admin-form-grid">
        <label>Challenge title<input required maxLength={160} value={form.title} onChange={(event) => setField("title", event.target.value)} /></label>
        <label>Difficulty<select value={form.difficulty} onChange={(event) => setField("difficulty", event.target.value)}><option value="beginner">Beginner</option><option value="intermediate">Intermediate</option><option value="advanced">Advanced</option></select></label>
        <label>Supported languages (comma-separated)<input required value={form.languages.join(", ")} onChange={(event) => setField("languages", event.target.value.split(",").map((value) => value.trim()).filter(Boolean))} /><small className="table-subtext">The current evaluation runner supports JavaScript only.</small></label>
        <label>Assessment status<select value={form.status} onChange={(event) => setField("status", event.target.value)}><option value="draft">Draft</option><option value="published">Published</option><option value="closed">Closed</option></select></label>
        <label>Required function name<input value={form.functionName} onChange={(event) => setField("functionName", event.target.value)} placeholder="Leave blank to infer a single function" /></label>
        <label>Duration (minutes)<input type="number" min={5} max={240} required value={form.timeLimitMinutes} onChange={(event) => setField("timeLimitMinutes", Number(event.target.value))} /></label>
        <label>Token budget<input type="number" min={100} max={100000} required value={form.tokenBudget} onChange={(event) => setField("tokenBudget", Number(event.target.value))} /></label>
        <label className="admin-full-width">Problem statement<textarea rows={4} required maxLength={12000} value={form.statement} onChange={(event) => setField("statement", event.target.value)} /></label>
        <fieldset className="admin-full-width rubric-fields bug-injection-fields"><legend>Reproducible bug injection (literal source replacement)</legend>
          <label>Find this code<textarea rows={2} required value={form.bugInjection.find} onChange={(event) => setField("bugInjection", { ...form.bugInjection, find: event.target.value })} /></label>
          <label>Replace it with<textarea rows={2} required value={form.bugInjection.replace} onChange={(event) => setField("bugInjection", { ...form.bugInjection, replace: event.target.value })} /></label>
          <label className="admin-full-width">Candidate-facing hint<textarea rows={2} value={form.bugInjection.description} onChange={(event) => setField("bugInjection", { ...form.bugInjection, description: event.target.value })} /></label>
        </fieldset>
        <fieldset className="admin-full-width rubric-fields"><legend>Scoring criteria (total 100)</legend>{Object.entries(form.rubric).map(([key, value]) => <label key={key}>{rubricLabel(key)}<input type="number" min={0} max={100} value={value} onChange={(event) => setField("rubric", { ...form.rubric, [key]: Number(event.target.value) })} /></label>)}</fieldset>
        <label className="admin-full-width">Test cases (JSON array; hidden test details are admin-only)<textarea rows={11} className="code-input" value={testsText} onChange={(event) => setTestsText(event.target.value)} /></label>
      </div>
      {formError && <div className="admin-alert admin-alert-error">{formError}</div>}
      <div className="admin-form-actions"><button type="button" className="admin-secondary-button" onClick={onCancel}>Cancel</button><button type="submit" className="admin-primary-button"><Check size={15} /> Save challenge</button></div>
    </form>
  );
}

function CandidatesPage({ accounts, currentUserId, publishedChallengeCount, onCreate, onToggle, onRoleChange }: {
  accounts: Account[];
  currentUserId: string;
  publishedChallengeCount: number;
  onCreate: (values: { name: string; email: string; password: string }) => void;
  onToggle: (account: Account) => void;
  onRoleChange: (account: Account) => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all");
  const [roleFilter, setRoleFilter] = useState<"all" | "candidate" | "admin">("all");
  const candidateCount = accounts.filter((account) => account.role === "candidate").length;
  const adminCount = accounts.length - candidateCount;
  const filteredAccounts = accounts.filter((account) => (
    (roleFilter === "all" || account.role === roleFilter)
    && (statusFilter === "all" || (statusFilter === "active" ? Boolean(account.isActive) : !account.isActive))
    && `${account.name} ${account.email}`.toLowerCase().includes(query.trim().toLowerCase())
  ));
  const stats = [
    { label: "User accounts", value: accounts.length, detail: "Registered profiles", icon: Users, tone: "purple" },
    { label: "Candidates", value: candidateCount, detail: "Assessment access", icon: ClipboardList, tone: "blue" },
    { label: "Administrators", value: adminCount, detail: "Platform access", icon: Check, tone: "green" },
    { label: "Shared challenges", value: publishedChallengeCount, detail: "Available to every candidate", icon: Code2, tone: "orange" },
  ];
  return (
    <>
      <div className="admin-stat-grid admin-candidate-summary">{stats.map(({ label, value, detail, icon: Icon, tone }) => <article className="admin-stat-card" key={label}><div className={`admin-stat-icon ${tone}`}><Icon size={18} /></div><div><span>{label}</span><strong>{formatNumber(value)}</strong><small>{detail}</small></div></article>)}</div>
      <div className="candidate-global-note"><Code2 size={17} /><div><strong>Published challenges are shared globally</strong><span>Every published challenge is available to all active candidates. Changes made in Challenge Management apply to everyone; no per-candidate question assignment is needed.</span></div></div>
      <section className="admin-panel">
        <div className="admin-panel-heading"><div><h2>Create candidate account</h2><p>New accounts automatically see all currently published challenges.</p></div><Users size={18} className="admin-muted-icon" /></div>
        <form className="candidate-create-form" onSubmit={(event) => { event.preventDefault(); onCreate({ name, email, password }); setName(""); setEmail(""); setPassword(""); }}>
          <label>Full name<input required minLength={2} maxLength={80} value={name} onChange={(event) => setName(event.target.value)} /></label>
          <label>Email<input type="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          <label>Initial password<input type="password" required minLength={8} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} /></label>
          <button className="admin-primary-button" type="submit"><Plus size={15} /> Create candidate</button>
        </form>
      </section>
      <section className="admin-panel"><div className="admin-panel-heading candidate-directory-heading"><div><h2>User directory</h2><p>{filteredAccounts.length} of {accounts.length} accounts · Role changes are saved to the database and require a new sign-in</p></div><div className="admin-search candidate-search"><Search size={14} /><input aria-label="Search accounts" placeholder="Search name or email" value={query} onChange={(event) => setQuery(event.target.value)} /></div></div>
        <div className="candidate-directory-tools"><div className="candidate-filter-groups"><div className="candidate-filters" role="group" aria-label="Filter accounts by role">{([
          ["all", "All accounts", accounts.length],
          ["candidate", "Candidates", candidateCount],
          ["admin", "Admins", adminCount],
        ] as const).map(([filter, label, count]) => <button key={filter} type="button" className="candidate-filter" aria-pressed={roleFilter === filter} onClick={() => setRoleFilter(filter)}>{label}<span>{count}</span></button>)}</div><select className="candidate-status-filter" aria-label="Filter accounts by status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}><option value="all">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option></select></div><span className="candidate-availability-note">{publishedChallengeCount} published {publishedChallengeCount === 1 ? "challenge" : "challenges"} shared with all active candidates</span></div>
        <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Account</th><th>Role</th><th>Status</th><th>Assessments</th><th>Tokens used</th><th>Manage access</th></tr></thead><tbody>
          {filteredAccounts.map((account) => <tr key={account.id}><td><strong>{account.name}</strong><span className="table-subtext">{account.email}</span></td><td><span className={`admin-status ${account.role}`}>{account.role === "admin" ? "Administrator" : "Candidate"}</span></td><td><span className={`admin-status ${account.isActive ? "published" : "closed"}`}>{account.isActive ? "Active" : "Inactive"}</span></td><td>{account.assessmentCount}{account.ongoingAssessments ? ` (${account.ongoingAssessments} ongoing)` : ""}</td><td>{formatNumber(account.tokensUsed)}</td><td><div className="candidate-account-actions">{account.id === currentUserId ? <span className="candidate-self-label">You</span> : <button className="admin-table-action" onClick={() => onRoleChange(account)}>{account.role === "admin" ? "Make candidate" : "Make admin"}</button>}<button className="admin-table-action" disabled={account.id === currentUserId} onClick={() => onToggle(account)}>{account.isActive ? "Deactivate" : "Activate"}</button></div></td></tr>)}
          {!filteredAccounts.length && <tr><td colSpan={6}><EmptyState text={accounts.length ? "No accounts match this search or filter." : "No user accounts found."} /></td></tr>}
        </tbody></table></div>
      </section>
    </>
  );
}

function AssessmentsPage({ assessments, query, setQuery, onExpand, expanded, feedbackDrafts, setFeedbackDrafts, onSaveFeedback, scoreDrafts, setScoreDrafts, onSaveScore, evaluation = false }: {
  assessments: Assessment[]; query: string; setQuery: (value: string) => void; onExpand: (id: string) => void;
  expanded: string; feedbackDrafts: Record<string, string>; setFeedbackDrafts: (drafts: Record<string, string>) => void;
  onSaveFeedback: (assessment: Assessment) => void;
  scoreDrafts: Record<string, ScoreFields>;
  setScoreDrafts: (drafts: Record<string, ScoreFields>) => void;
  onSaveScore: (assessment: Assessment) => void;
  evaluation?: boolean;
}) {
  const [statusFilter, setStatusFilter] = useState("all");
  const statusCounts = {
    all: assessments.length,
    in_progress: assessments.filter((assessment) => assessment.status === "in_progress").length,
    submitted: assessments.filter((assessment) => assessment.status === "submitted").length,
    expired: assessments.filter((assessment) => assessment.status === "expired").length,
  };
  const visibleAssessments = statusFilter === "all" ? assessments : assessments.filter((assessment) => assessment.status === statusFilter);
  const scoredAssessments = assessments.filter((assessment) => assessment.totalScore != null);
  const averageScore = scoredAssessments.length
    ? Math.round(scoredAssessments.reduce((total, assessment) => total + (assessment.totalScore ?? 0), 0) / scoredAssessments.length)
    : null;
  const feedbackPending = assessments.filter((assessment) => assessment.status === "submitted" && !assessment.feedback?.trim()).length;
  const latestRuns = assessments.map((assessment) => latestTestRun(assessment)).filter((run) => run && run.results.length);
  const latestTestCounts = latestRuns.reduce((counts, run) => ({
    passed: counts.passed + run.results.filter((result) => result.passed).length,
    total: counts.total + run.results.length,
  }), { passed: 0, total: 0 });
  return (
    <>
      {evaluation && <div className="admin-stat-grid admin-evaluation-summary">
        <article className="admin-stat-card"><div className="admin-stat-icon purple"><BookOpen size={18} /></div><div><span>Scored assessments</span><strong>{formatNumber(scoredAssessments.length)}</strong><small>Of {formatNumber(assessments.length)} total</small></div></article>
        <article className="admin-stat-card"><div className="admin-stat-icon green"><Check size={18} /></div><div><span>Average score</span><strong>{averageScore === null ? "—" : `${averageScore}/100`}</strong><small>Scored assessments only</small></div></article>
        <article className="admin-stat-card"><div className="admin-stat-icon blue"><Code2 size={18} /></div><div><span>Latest tests passed</span><strong>{latestTestCounts.total ? `${latestTestCounts.passed}/${latestTestCounts.total}` : "—"}</strong><small>Across the latest run per assessment</small></div></article>
        <article className="admin-stat-card"><div className="admin-stat-icon orange"><MessageSquareText size={18} /></div><div><span>Feedback pending</span><strong>{formatNumber(feedbackPending)}</strong><small>Submitted assessments without feedback</small></div></article>
      </div>}
      {!evaluation && <MonitoringOverview assessments={visibleAssessments} />}
      <section className={`admin-panel${evaluation ? " evaluation-panel" : ""}`}><div className="admin-panel-heading"><div><h2>{evaluation ? "Candidate scorecards" : "Assessment sessions"}</h2><p>{evaluation ? "Rubric scores, test-case pass counts, and reviewer feedback." : `${formatNumber(visibleAssessments.length)} sessions shown · Expand a row to inspect the full session record.`}</p></div><div className="monitor-panel-controls"><label className="admin-search"><Search size={15} /><input placeholder="Search candidates…" value={query} onChange={(event) => setQuery(event.target.value)} /></label>{!evaluation && <select className="monitor-status-filter" aria-label="Filter assessment sessions by status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">All statuses ({statusCounts.all})</option><option value="in_progress">In progress ({statusCounts.in_progress})</option><option value="submitted">Submitted ({statusCounts.submitted})</option><option value="expired">Expired ({statusCounts.expired})</option></select>}</div></div>
        <AssessmentTable assessments={visibleAssessments} expanded={expanded} onExpand={onExpand} feedbackDrafts={feedbackDrafts} setFeedbackDrafts={setFeedbackDrafts} onSaveFeedback={onSaveFeedback} scoreDrafts={scoreDrafts} setScoreDrafts={setScoreDrafts} onSaveScore={onSaveScore} evaluation={evaluation} monitoring={!evaluation} />
      </section>
    </>
  );
}

function MonitoringOverview({ assessments }: { assessments: Assessment[] }) {
  const statusRows = [
    { label: "In progress", value: assessments.filter((assessment) => assessment.status === "in_progress").length, tone: "live" },
    { label: "Submitted", value: assessments.filter((assessment) => assessment.status === "submitted").length, tone: "submitted" },
    { label: "Expired", value: assessments.filter((assessment) => assessment.status === "expired").length, tone: "expired" },
  ];
  const maxStatus = Math.max(1, ...statusRows.map((row) => row.value));
  const phases = (["initial", "debug"] as const).map((phase) => {
    const runs = assessments.flatMap((assessment) => assessment.testRuns.filter((run) => run.phase === phase));
    return {
      label: phase === "initial" ? "Initial" : "Debug",
      passed: runs.filter((run) => run.status === "passed").length,
      failed: runs.filter((run) => run.status === "failed").length,
      other: runs.filter((run) => run.status !== "passed" && run.status !== "failed").length,
    };
  });
  const challengeUsage = Object.values(assessments.reduce<Record<string, { title: string; tokens: number; sessions: number }>>((usage, assessment) => {
    const current = usage[assessment.challengeTitle] ?? { title: assessment.challengeTitle, tokens: 0, sessions: 0 };
    current.tokens += assessment.tokensUsed;
    current.sessions += 1;
    usage[assessment.challengeTitle] = current;
    return usage;
  }, {})).sort((left, right) => right.tokens - left.tokens).slice(0, 5);
  const maxChallengeTokens = Math.max(1, ...challengeUsage.map((challenge) => challenge.tokens));
  const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + index);
    return { date, key: dayKey(date), label: date.toLocaleDateString([], { weekday: "short" }), count: 0 };
  });
  const dayCounts = new Map(days.map((day) => [day.key, day]));
  assessments.forEach((assessment) => {
    const started = new Date(assessment.startedAt);
    const day = dayCounts.get(dayKey(started));
    if (day && Number.isFinite(started.getTime())) day.count += 1;
  });
  const maxDayCount = Math.max(1, ...days.map((day) => day.count));
  const totalTokens = assessments.reduce((total, assessment) => total + assessment.tokensUsed, 0);
  const scored = assessments.filter((assessment) => assessment.totalScore != null);
  const averageScore = scored.length
    ? Math.round(scored.reduce((total, assessment) => total + (assessment.totalScore ?? 0), 0) / scored.length)
    : null;
  const cards = [
    { label: "Sessions", value: formatNumber(assessments.length), detail: "In the current view", icon: ClipboardList, tone: "purple" },
    { label: "In progress", value: formatNumber(statusRows[0].value), detail: "Live candidate sessions", icon: Gauge, tone: "blue" },
    { label: "Submitted", value: formatNumber(statusRows[1].value), detail: "Completed sessions", icon: Check, tone: "green" },
    { label: "Tokens used", value: formatNumber(totalTokens), detail: `Average score ${averageScore === null ? "—" : `${averageScore}/100`}`, icon: BarChart3, tone: "orange" },
  ];
  return (
    <>
      <div className="admin-stat-grid monitoring-stat-grid">{cards.map(({ label, value, detail, icon: Icon, tone }) => <article className="admin-stat-card" key={label}><div className={`admin-stat-icon ${tone}`}><Icon size={18} /></div><div><span>{label}</span><strong>{value}</strong><small>{detail}</small></div></article>)}</div>
      <div className="monitor-chart-grid">
        <section className="admin-panel monitor-chart-card"><div className="monitor-chart-heading"><div><h2>Session status</h2><p>Distribution of visible assessment sessions</p></div><ClipboardList size={17} /></div><div className="monitor-bar-list" role="img" aria-label={statusRows.map((row) => `${row.label}: ${row.value}`).join(", ")}>{statusRows.map((row) => <div className="monitor-bar-row" key={row.label}><span>{row.label}</span><div className="monitor-bar-track"><span className={row.tone} style={{ width: `${(row.value / maxStatus) * 100}%` }} /></div><strong>{formatNumber(row.value)}</strong></div>)}</div></section>
        <section className="admin-panel monitor-chart-card"><div className="monitor-chart-heading"><div><h2>Test run outcomes</h2><p>Passed and failed executions by phase</p></div><Code2 size={17} /></div><div className="monitor-outcome-list" role="img" aria-label={phases.map((phase) => `${phase.label}: ${phase.passed} passed, ${phase.failed} failed, ${phase.other} other`).join(". ")}>{phases.map((phase) => { const total = phase.passed + phase.failed + phase.other; return <div className="monitor-outcome-row" key={phase.label}><div className="monitor-outcome-label"><strong>{phase.label}</strong><span>{total} runs</span></div><div className="monitor-stacked-track">{total > 0 && <><span className="passed" style={{ width: `${(phase.passed / total) * 100}%` }} /><span className="failed" style={{ width: `${(phase.failed / total) * 100}%` }} /><span className="other" style={{ width: `${(phase.other / total) * 100}%` }} /></>}</div><div className="monitor-outcome-counts"><span>{phase.passed} passed</span><span>{phase.failed} failed</span>{phase.other > 0 && <span>{phase.other} other</span>}</div></div>; })}</div><div className="monitor-legend"><span><i className="passed" />Passed</span><span><i className="failed" />Failed</span><span><i className="other" />Other</span></div></section>
        <section className="admin-panel monitor-chart-card"><div className="monitor-chart-heading"><div><h2>Activity · last 7 days</h2><p>Sessions started per day</p></div><BarChart3 size={17} /></div><div className="monitor-activity-chart" role="img" aria-label={days.map((day) => `${day.label}: ${day.count} sessions`).join(", ")}>{days.map((day) => <div className="monitor-activity-day" key={day.key}><strong>{day.count}</strong><div className="monitor-activity-track"><span style={{ height: `${day.count ? Math.max(8, (day.count / maxDayCount) * 100) : 3}%` }} /></div><small>{day.label}</small></div>)}</div></section>
        <section className="admin-panel monitor-chart-card"><div className="monitor-chart-heading"><div><h2>Token use by challenge</h2><p>Largest total consumption in this view</p></div><Gauge size={17} /></div>{challengeUsage.length ? <div className="monitor-bar-list" role="img" aria-label={challengeUsage.map((challenge) => `${challenge.title}: ${challenge.tokens} tokens across ${challenge.sessions} sessions`).join(", ")}>{challengeUsage.map((challenge) => <div className="monitor-bar-row monitor-token-row" key={challenge.title}><span title={challenge.title}>{challenge.title}</span><div className="monitor-bar-track"><span className="tokens" style={{ width: `${(challenge.tokens / maxChallengeTokens) * 100}%` }} /></div><strong>{formatNumber(challenge.tokens)}</strong><small>{challenge.sessions} sessions</small></div>)}</div> : <EmptyState text="No token usage to chart yet." />}</section>
      </div>
    </>
  );
}

function AssessmentTable({ assessments, expanded = "", onExpand, feedbackDrafts = {}, setFeedbackDrafts, onSaveFeedback, scoreDrafts = {}, setScoreDrafts, onSaveScore, evaluation = false, monitoring = false, showActions = true }: {
  assessments: Assessment[]; expanded?: string; onExpand?: (id: string) => void;
  feedbackDrafts?: Record<string, string>; setFeedbackDrafts?: (drafts: Record<string, string>) => void;
  onSaveFeedback?: (assessment: Assessment) => void;
  scoreDrafts?: Record<string, ScoreFields>;
  setScoreDrafts?: (drafts: Record<string, ScoreFields>) => void;
  onSaveScore?: (assessment: Assessment) => void;
  evaluation?: boolean;
  monitoring?: boolean;
  showActions?: boolean;
}) {
  const columnCount = 5 + (monitoring ? 2 : 0) + (evaluation || monitoring ? 1 : 0) + (showActions ? 1 : 0);
  return (
    <div className={`admin-table-wrap${showActions ? " assessment-table-wrap" : ""}${evaluation ? " evaluation-table-wrap" : ""}${monitoring ? " monitoring-table-wrap" : ""}`}>
      <table className="admin-table">
        <thead><tr><th>Candidate</th><th>Challenge</th><th>Status</th>{monitoring && <><th>Started</th><th>Duration</th></>}<th>Token use</th><th>Score</th>{(evaluation || monitoring) && <th>Tests passed</th>}{showActions && <th />}</tr></thead>
        <tbody>
          {assessments.map((assessment) => <FragmentRows key={assessment.id} assessment={assessment} expanded={expanded === assessment.id} onExpand={onExpand ? () => onExpand(assessment.id) : undefined} feedback={feedbackDrafts[assessment.id] ?? assessment.feedback ?? ""} setFeedback={(feedback) => setFeedbackDrafts?.({ ...feedbackDrafts, [assessment.id]: feedback })} onSaveFeedback={() => onSaveFeedback?.(assessment)} score={scoreDrafts?.[assessment.id] ?? { promptQuality: assessment.promptQuality ?? 0, promptImprovement: assessment.promptImprovement ?? 0, testCases: assessment.testCases ?? 0, debugTestCases: assessment.debugTestCases ?? 0 }} setScore={(field, value) => scoreDrafts && setScoreDrafts?.({ ...scoreDrafts, [assessment.id]: { ...(scoreDrafts[assessment.id] ?? { promptQuality: assessment.promptQuality ?? 0, promptImprovement: assessment.promptImprovement ?? 0, testCases: assessment.testCases ?? 0, debugTestCases: assessment.debugTestCases ?? 0 }), [field]: value } })} onSaveScore={() => onSaveScore?.(assessment)} evaluation={evaluation} monitoring={monitoring} showActions={showActions} />)}
          {!assessments.length && <tr><td colSpan={columnCount}><EmptyState text="No assessment sessions to show." /></td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function FragmentRows({ assessment, expanded, onExpand, feedback, setFeedback, onSaveFeedback, score, setScore, onSaveScore, evaluation, monitoring, showActions }: {
  assessment: Assessment; expanded: boolean; onExpand?: () => void; feedback: string;
  setFeedback: (value: string) => void; onSaveFeedback: () => void;
  score: ScoreFields;
  setScore: (field: keyof ScoreFields, value: number) => void;
  onSaveScore: () => void;
  evaluation: boolean;
  monitoring: boolean;
  showActions: boolean;
}) {
  return (
    <>
      <tr className={onExpand ? "assessment-row" : undefined} onClick={onExpand}><td><strong>{assessment.candidateName}</strong><span className="table-subtext">{assessment.email}</span>{assessment.id.startsWith("demo-completed-") && <span className="synthetic-row-label">Synthetic demo data</span>}</td><td>{assessment.challengeTitle}</td><td><span className={`admin-status ${assessment.status === "submitted" ? "published" : "draft"}`}>{assessment.status}</span></td>{monitoring && <><td>{formatDateTime(assessment.startedAt)}</td><td>{sessionDuration(assessment)}</td></>}<td>{formatNumber(assessment.tokensUsed)} / {formatNumber(assessment.tokenBudget)}</td><td>{assessment.totalScore == null ? <span className="table-subtext">{assessment.status === "submitted" ? "Scoring pending" : "—"}</span> : <strong>{assessment.totalScore}/100</strong>}</td>{(evaluation || monitoring) && <td><TestRunReport assessment={assessment} /></td>}{showActions && <td><button className="admin-table-action" onClick={(event) => { event.stopPropagation(); onExpand?.(); }}>{expanded ? "Close" : evaluation ? "Review & feedback" : "Details"} <ChevronDown size={13} /></button></td>}</tr>
      {expanded && <tr><td colSpan={5 + (monitoring ? 2 : 0) + (evaluation || monitoring ? 1 : 0) + (showActions ? 1 : 0)}><div className="assessment-detail">
        {monitoring && <section className="monitor-session-details"><h4><ClipboardList size={14} /> Session details</h4><div className="monitor-session-facts"><span><small>Candidate</small><strong>{assessment.candidateName} · {assessment.email}</strong></span><span><small>Session status</small><strong>{assessment.status}</strong></span><span><small>Started</small><strong>{formatDateTime(assessment.startedAt)}</strong></span><span><small>Last updated</small><strong>{formatDateTime(assessment.updatedAt)}</strong></span><span><small>Submitted</small><strong>{formatDateTime(assessment.submittedAt)}</strong></span><span><small>Duration</small><strong>{sessionDuration(assessment)}</strong></span><span><small>Token use / budget</small><strong>{formatNumber(assessment.tokensUsed)} / {formatNumber(assessment.tokenBudget)}</strong></span><span><small>Challenge</small><strong>{assessment.challengeTitle}</strong></span><span><small>Bug injected / debug edits</small><strong>{assessment.bugInjected ? "Yes" : "No"} / {assessment.debugAttempts}</strong></span></div>{assessment.challengeStatement && <div className="monitor-challenge-statement"><strong>Challenge statement</strong><p>{assessment.challengeStatement}</p></div>}</section>}
        <div className="assessment-detail-grid">
          <section><h4><Gauge size={14} /> Scoring breakdown</h4>{assessment.totalScore == null ? <p className="table-subtext">No rubric score has been recorded yet.</p> : <div className="score-breakdown"><span>Prompt Quality <b>{assessment.promptQuality}/40</b></span><span>Prompt Improvement <b>{assessment.promptImprovement}/10</b></span><span>Test Cases <b>{assessment.testCases}/30</b></span><span>Debugging <b>{assessment.debugTestCases}/20</b></span><strong>Total <b>{assessment.totalScore}/100</b></strong></div>}
            {evaluation && <div className="admin-score-editor">{([
              ["promptQuality", "Prompt Quality (40)", 40],
              ["promptImprovement", "Prompt Improvement (10)", 10],
              ["testCases", "Test Cases (30)", 30],
              ["debugTestCases", "Debugging (20)", 20],
            ] as Array<[keyof ScoreFields, string, number]>).map(([field, label, maximum]) => <label key={field}>{label}<input type="number" min={0} max={maximum} step={0.5} value={score[field]} onChange={(event) => setScore(field, Number(event.target.value))} /></label>)}<button className="admin-primary-button" onClick={(event) => { event.stopPropagation(); onSaveScore(); }}><Check size={13} /> Save score</button></div>}
          </section>
          <section><h4><Code2 size={14} /> Latest submitted code</h4><pre className="review-code">{assessment.code || "No code saved."}</pre><p className="table-subtext">Bug injected: {assessment.bugInjected ? "Yes" : "No"} · Debug edits: {assessment.debugAttempts}</p></section>
          <section><h4><MessageSquareText size={14} /> Prompt history ({assessment.prompts.length})</h4>{assessment.prompts.length ? assessment.prompts.map((turn, index) => <div className="review-prompt" key={`${assessment.id}-prompt-${index}`}><strong>Prompt {index + 1} · {formatNumber(turn.tokensUsed)} tokens{turn.contextTurnCount == null ? "" : ` · ${turn.contextTurnCount} context turns`}</strong>{monitoring && <time>{formatDateTime(turn.createdAt)}</time>}<p>{turn.prompt}</p><small>{turn.response}</small></div>) : <p className="table-subtext">No prompt history recorded.</p>}</section>
          <section><h4><FilePlus2 size={14} /> Revisions and tests</h4><p>{assessment.revisions.length} code revisions · {assessment.testRuns.length} test runs</p>{assessment.revisions.map((revision, index) => <details className="monitor-revision" key={`${assessment.id}-revision-${index}`}><summary>{revision.revisionType} revision · {formatDateTime(revision.createdAt)}</summary><pre className="review-code">{revision.code || "No code saved."}</pre></details>)}{assessment.testRuns.map((run, index) => <div className="review-prompt monitor-run-detail" key={`${assessment.id}-run-${index}`}><strong>{run.phase} · {run.status}</strong><time>{formatDateTime(run.createdAt)}</time>{run.results.map((result, resultIndex) => <div className={`monitor-test-result ${result.passed ? "passed" : "failed"}`} key={result.id ?? resultIndex}><strong>{result.visibility === "hidden" ? "Hidden test" : result.name} · {result.passed ? "Passed" : "Failed"}{result.weight == null ? "" : ` · weight ${result.weight}`}</strong><span>Input: {formatTestValue(result.input)}</span><span>Expected: {formatTestValue(result.expected)}</span><span>Actual: {formatTestValue(result.actual)}</span>{result.error && <span>Error: {result.error}</span>}</div>)}</div>)}</section>
        </div>
        <div className="feedback-review-heading"><div><strong>Reviewer feedback</strong><span>Save feedback with this assessment review.</span></div><small>{feedback.length}/4,000</small></div>
        <div className="feedback-editor"><label>Feedback<textarea rows={3} maxLength={4000} value={feedback} onChange={(event) => setFeedback(event.target.value)} placeholder="Add feedback about the candidate's approach, test coverage, or next steps..." /></label><button className="admin-primary-button" disabled={!feedback.trim()} onClick={(event) => { event.stopPropagation(); onSaveFeedback(); }}><Check size={14} /> Save feedback</button></div>
        {assessment.id.startsWith("demo-completed-") && <div className="synthetic-note">Synthetic demo scorecard — illustrative data, not a result from a real test execution.</div>}
      </div></td></tr>}
    </>
  );
}

function TestRunReport({ assessment }: { assessment: Assessment }) {
  const phases = [
    { key: "initial", label: "Initial" },
    { key: "debug", label: "Debug" },
  ] as const;
  return (
    <div className="evaluation-test-summary">
      {phases.map(({ key, label }) => {
        const run = latestTestRun(assessment, key);
        const counts = testRunCounts(run);
        const status = !run ? "pending" : run.status === "passed" ? "passed" : "failed";
        return <span className={`evaluation-test-phase ${status}`} key={key}><small>{label}</small><strong>{run ? `${counts.passed}/${counts.total}` : "—"}</strong></span>;
      })}
    </div>
  );
}

function TokenAnalytics({ rows, assessments }: {
  rows: Array<{ name: string; email: string; tokensUsed: number; assessments: number }>;
  assessments: Assessment[];
}) {
  const [query, setQuery] = useState("");
  const totalTokens = rows.reduce((total, row) => total + row.tokensUsed, 0);
  const totalSessions = rows.reduce((total, row) => total + row.assessments, 0);
  const totalBudget = assessments.reduce((total, assessment) => total + assessment.tokenBudget, 0);
  const averageTokens = totalSessions ? Math.round(totalTokens / totalSessions) : 0;
  const budgetUsage = totalBudget ? Math.round((totalTokens / totalBudget) * 100) : 0;
  const visibleRows = rows.filter((row) => `${row.name} ${row.email}`.toLowerCase().includes(query.toLowerCase()));
  return (
    <div className="token-analytics-page">
      <div className="admin-stat-grid token-analytics-summary">
        <article className="admin-stat-card"><div className="admin-stat-icon purple"><Gauge size={18} /></div><div><span>Total tokens used</span><strong>{formatNumber(totalTokens)}</strong><small>Across candidate sessions</small></div></article>
        <article className="admin-stat-card"><div className="admin-stat-icon blue"><ClipboardList size={18} /></div><div><span>Assessment sessions</span><strong>{formatNumber(totalSessions)}</strong><small>Including completed and active sessions</small></div></article>
        <article className="admin-stat-card"><div className="admin-stat-icon green"><BarChart3 size={18} /></div><div><span>Average per session</span><strong>{formatNumber(averageTokens)}</strong><small>Tokens per candidate assessment</small></div></article>
        <article className="admin-stat-card"><div className="admin-stat-icon orange"><Users size={18} /></div><div><span>Budget used</span><strong>{budgetUsage}%</strong><small>{formatNumber(totalTokens)} of {formatNumber(totalBudget)} allocated tokens</small></div></article>
      </div>
      <section className="admin-panel token-analytics-panel">
        <div className="admin-panel-heading token-analytics-heading"><div><h2>Token usage by candidate</h2><p>Compare token consumption against the combined challenge budgets for each candidate’s sessions.</p></div><label className="admin-search"><Search size={15} /><input placeholder="Search candidates…" value={query} onChange={(event) => setQuery(event.target.value)} /></label></div>
        <div className="token-analytics-legend"><span>Candidate and session activity</span><span>Budget utilization</span><span>Total usage</span></div>
        <div className="token-analytics-list">{visibleRows.map((row) => {
          const candidateSessions = assessments.filter((assessment) => assessment.email.toLowerCase() === row.email.toLowerCase());
          const candidateBudget = candidateSessions.reduce((total, assessment) => total + assessment.tokenBudget, 0);
          const utilization = candidateBudget ? Math.round((row.tokensUsed / candidateBudget) * 100) : 0;
          const activeSessions = candidateSessions.filter((assessment) => assessment.status === "in_progress").length;
          const average = row.assessments ? Math.round(row.tokensUsed / row.assessments) : 0;
          const latestActivity = candidateSessions.reduce<string | undefined>((latest, assessment) => {
            const current = assessment.updatedAt || assessment.submittedAt || assessment.startedAt;
            const currentTime = Date.parse(current);
            return Number.isFinite(currentTime) && (!latest || currentTime > Date.parse(latest)) ? current : latest;
          }, undefined);
          const challengeUsage = Object.values(candidateSessions.reduce<Record<string, { title: string; tokens: number; sessions: number }>>((usage, assessment) => {
            const current = usage[assessment.challengeTitle] ?? { title: assessment.challengeTitle, tokens: 0, sessions: 0 };
            current.tokens += assessment.tokensUsed;
            current.sessions += 1;
            usage[assessment.challengeTitle] = current;
            return usage;
          }, {}));
          return <article className="token-analytics-row" key={row.email}>
            <div className="token-analytics-person"><strong>{row.name}</strong><span>{row.email}</span><small>{formatNumber(row.assessments)} sessions · {formatNumber(activeSessions)} in progress · Last activity {formatDateTime(latestActivity)}</small></div>
            <div className="token-analytics-usage"><div className="token-analytics-meter"><span style={{ width: `${Math.min(100, utilization)}%` }} /></div><small>{utilization}% of {formatNumber(candidateBudget)} allocated tokens</small></div>
            <div className="token-analytics-total"><strong>{formatNumber(row.tokensUsed)}</strong><span>tokens used</span><small>{formatNumber(average)} average / session</small></div>
            <details className="token-analytics-details"><summary>View usage breakdown</summary><div className="token-detail-content">
              <div className="token-detail-section"><h3>By challenge</h3>{challengeUsage.length ? challengeUsage.map((challenge) => <div className="token-detail-line" key={challenge.title}><span>{challenge.title} · {challenge.sessions} {challenge.sessions === 1 ? "session" : "sessions"}</span><strong>{formatNumber(challenge.tokens)} tokens</strong></div>) : <p>No assessment sessions recorded.</p>}</div>
              <div className="token-detail-section"><h3>Assessment sessions</h3>{candidateSessions.length ? candidateSessions.map((assessment) => <div className="token-detail-session" key={assessment.id}><div><strong>{assessment.challengeTitle}</strong><span>{assessment.status} · Started {formatDateTime(assessment.startedAt)}</span></div><div><strong>{formatNumber(assessment.tokensUsed)} / {formatNumber(assessment.tokenBudget)}</strong><span>{assessment.totalScore == null ? "Score pending" : `Score ${assessment.totalScore}/100`}</span></div></div>) : <p>No session-level usage yet.</p>}</div>
            </div></details>
          </article>;
        })}{!visibleRows.length && <EmptyState text={rows.length ? "No candidates match this search." : "No candidate token usage to show yet."} />}</div>
        <p className="token-analytics-note">Per-candidate totals include synthetic demo assessment records where present. Usage bars show each candidate’s total token use relative to the combined budgets of their assessment sessions.</p>
      </section>
    </div>
  );
}

function ReportsPage({ overview, assessments }: { overview: Overview | null; assessments: Assessment[] }) {
  const scored = assessments.filter((assessment) => assessment.totalScore != null);
  const completed = assessments.filter((assessment) => assessment.status === "submitted").length;
  const averageScore = scored.length
    ? Math.round(scored.reduce((total, assessment) => total + (assessment.totalScore ?? 0), 0) / scored.length)
    : null;
  const totalTokens = overview?.totalTokens ?? assessments.reduce((total, assessment) => total + assessment.tokensUsed, 0);
  const averageUsage = assessments.length ? Math.round(totalTokens / assessments.length) : 0;
  const feedbackCount = assessments.filter((assessment) => assessment.feedback?.trim()).length;
  const latestRuns = assessments.map((assessment) => latestTestRun(assessment)).filter((run) => run && run.results.length);
  const latestTestCounts = latestRuns.reduce((counts, run) => ({
    passed: counts.passed + run.results.filter((result) => result.passed).length,
    total: counts.total + run.results.length,
  }), { passed: 0, total: 0 });
  const metrics = [
    { label: "Assessment sessions", value: formatNumber(assessments.length), detail: "All candidate sessions", icon: ClipboardList, tone: "purple" },
    { label: "Completed", value: formatNumber(completed), detail: `${assessments.length ? Math.round((completed / assessments.length) * 100) : 0}% completion rate`, icon: Check, tone: "green" },
    { label: "Average score", value: averageScore === null ? "—" : `${averageScore}/100`, detail: `${formatNumber(scored.length)} scored sessions`, icon: BarChart3, tone: "blue" },
    { label: "Reviewer feedback", value: `${formatNumber(feedbackCount)} / ${formatNumber(assessments.length)}`, detail: "Assessments with feedback", icon: MessageSquareText, tone: "orange" },
    { label: "Latest tests passed", value: latestTestCounts.total ? `${latestTestCounts.passed}/${latestTestCounts.total}` : "—", detail: "Across the latest run per session", icon: Code2, tone: "green" },
    { label: "AI tokens used", value: formatNumber(totalTokens), detail: `${formatNumber(averageUsage)} average tokens / session`, icon: Gauge, tone: "purple" },
  ];
  return (
    <div className="reports-page">
      <div className="admin-stat-grid report-summary-grid">{metrics.map(({ label, value, detail, icon: Icon, tone }) => <article className="admin-stat-card" key={label}><div className={`admin-stat-icon ${tone}`}><Icon size={18} /></div><div><span>{label}</span><strong>{value}</strong><small>{detail}</small></div></article>)}</div>
      <div className="reports-grid">
        <section className="admin-panel report-highlight"><div className="report-icon"><BarChart3 size={21} /></div><h2>Assessment performance report</h2><p>Download a workbook containing assessment scorecards and per-candidate token analytics. The preview below reflects the currently recorded session data.</p><a className="admin-primary-button report-download" href="/api/admin/reports.xlsx"><ArrowDownToLine size={16} /> Download Excel report</a><div className="report-export-meta"><span><strong>{formatNumber(assessments.length)}</strong> session records</span><span><strong>2</strong> worksheets</span><span><strong>{formatNumber(overview?.scorecards ?? scored.length)}</strong> scored records</span></div></section>
        <section className="admin-panel report-export-contents"><div className="admin-panel-heading"><div><h2>Workbook contents</h2><p>Fields included in each exported worksheet.</p></div></div>
          <div className="report-sheet"><ClipboardList size={18} /><div><strong>Assessment scorecards</strong><span>Candidate name and email, synthetic/real record type, challenge, status, tokens used and budget, four rubric scores, total score, reviewer feedback, start and submission dates.</span></div></div>
          <div className="report-sheet"><Gauge size={18} /><div><strong>Token analytics</strong><span>Candidate name and email, record type, total tokens used, and assessment count.</span></div></div>
          <div className="synthetic-note">Synthetic demo accounts are labeled in the export so their illustrative results are not confused with real candidate results.</div>
        </section>
      </div>
      <section className="admin-panel report-preview-panel"><div className="admin-panel-heading"><div><h2>Assessment scorecard preview</h2><p>Latest {Math.min(assessments.length, 10)} of {formatNumber(assessments.length)} sessions · expand a record for its rubric, feedback, and activity details.</p></div></div>
        <div className="admin-table-wrap"><table className="admin-table report-preview-table"><thead><tr><th>Candidate</th><th>Challenge</th><th>Status</th><th>Score</th><th>Latest tests</th><th>Token use</th><th>Started</th><th>Record details</th></tr></thead><tbody>
          {assessments.slice(0, 10).map((assessment) => {
            const latestRun = latestTestRun(assessment);
            const counts = testRunCounts(latestRun);
            return <tr key={assessment.id}>
              <td><strong>{assessment.candidateName}</strong><span className="table-subtext">{assessment.email}</span>{assessment.id.startsWith("demo-completed-") && <span className="synthetic-row-label">Synthetic demo</span>}</td>
              <td>{assessment.challengeTitle}</td>
              <td><span className={`admin-status ${assessment.status === "submitted" ? "published" : "draft"}`}>{assessment.status}</span></td>
              <td>{assessment.totalScore == null ? "Pending" : <strong>{assessment.totalScore}/100</strong>}</td>
              <td>{latestRun ? `${latestRun.phase} · ${counts.passed}/${counts.total}` : "No runs"}</td>
              <td>{formatNumber(assessment.tokensUsed)} / {formatNumber(assessment.tokenBudget)}</td>
              <td>{formatDateTime(assessment.startedAt)}</td>
              <td><details className="report-record-details"><summary>View details</summary><div><strong>Rubric</strong><span>Prompt quality {assessment.promptQuality ?? "—"}/40 · Improvement {assessment.promptImprovement ?? "—"}/10 · Tests {assessment.testCases ?? "—"}/30 · Debugging {assessment.debugTestCases ?? "—"}/20</span><strong>Activity</strong><span>{assessment.prompts.length} prompts · {assessment.revisions.length} code revisions · {assessment.testRuns.length} test runs · Bug injected: {assessment.bugInjected ? "Yes" : "No"}</span><strong>Feedback</strong><span>{assessment.feedback?.trim() || "No reviewer feedback recorded."}</span><strong>Dates</strong><span>Started {formatDateTime(assessment.startedAt)} · Submitted {formatDateTime(assessment.submittedAt)}</span></div></details></td>
            </tr>;
          })}
          {!assessments.length && <tr><td colSpan={8}><EmptyState text="No assessment records are available to report yet." /></td></tr>}
        </tbody></table></div>
      </section>
    </div>
  );
}

function EmptyState({ text }: { text: string }) {
  return <div className="admin-empty"><BookOpen size={19} /><span>{text}</span></div>;
}

function rubricLabel(key: string) {
  const labels: Record<string, string> = {
    promptQuality: "Prompt Quality",
    promptImprovement: "Prompt Improvement",
    testCases: "Test Cases",
    debugTestCases: "Debugging",
  };
  return labels[key] ?? key;
}
