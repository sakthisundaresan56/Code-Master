import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  CircleHelp,
  Clock3,
  Code2,
  Eye,
  EyeOff,
  FileCode2,
  Gauge,
  History,
  Lightbulb,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  Mail,
  MessageSquareText,
  Play,
  Plus,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  UserRound,
  X,
} from "lucide-react";
import BrandIdentity from "./BrandIdentity";
import AdminDashboard from "./AdminDashboard";

type User = {
  id: string;
  name: string;
  email: string;
  role: "admin" | "candidate";
};

type Challenge = {
  id: string;
  title: string;
  statement: string;
  language: string;
  languages?: string[];
  difficulty?: string;
  functionName?: string;
  timeLimitMinutes: number;
  tokenBudget: number;
  testCount: number;
  publicTestCount?: number;
};

type Session = {
  id: string;
  challengeId: string;
  candidateName: string;
  startedAt: string;
  tokenBudget: number;
  tokensUsed: number;
  code?: string;
  status?: string;
  bugInjected?: number;
  initialPassed?: number;
  secondsRemaining?: number;
};

type PublicTestResult = {
  id: string;
  name: string;
  input: unknown;
  expected: unknown;
  actual?: unknown;
  passed: boolean;
  error?: string | null;
};

type TestRunResult = {
  phase: "initial" | "debug";
  status: "passed" | "failed";
  passed: boolean;
  results: PublicTestResult[];
  hiddenSummary: { passed: number; total: number; allPassed: boolean };
  testScore: number;
  bugInjected: boolean;
  injectedCode?: string;
  bugDescription?: string;
  warning?: string;
  phaseComplete: boolean;
  message: string;
};

type CandidateResult = {
  sessionId: string;
  challengeId: string;
  challengeTitle: string;
  status: string;
  startedAt: string;
  submittedAt?: string;
  tokensUsed: number;
  tokenBudget: number;
  promptQuality?: number;
  promptImprovement?: number;
  testCases?: number;
  debugTestCases?: number;
  feedback?: string;
};

type Turn = {
  id: number;
  prompt: string;
  response: string;
  tokensUsed: number;
  createdAt: string;
};

const starterCode = `function sumEvenNumbers(numbers) {
  return numbers
    .filter((number) => number % 2 === 0)
    .reduce((sum, number) => sum + number, 0);
}`;

const formatNumber = (value: number) => new Intl.NumberFormat("en-US").format(value);

function getWorkspaceErrorContext(testRun: TestRunResult | null, workspaceError: string) {
  const context = workspaceError.trim() ? [`Workspace message: ${workspaceError.trim().slice(0, 200)}`] : [];
  const failedTests = testRun?.results.filter((result) => !result.passed).slice(0, 2) ?? [];
  for (const result of failedTests) {
    const outcome = `input ${JSON.stringify(result.input)}, expected ${JSON.stringify(result.expected)}, received ${JSON.stringify(result.actual)}${result.error ? ` (${result.error})` : ""}`;
    context.push(`${result.name}: ${outcome.slice(0, 180)}`);
  }
  return context.join("; ").slice(0, 500);
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [authError, setAuthError] = useState("");
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [challenges, setChallenges] = useState<Challenge[]>([]);
  const [results, setResults] = useState<CandidateResult[]>([]);
  const [resultsLoading, setResultsLoading] = useState(false);
  const [testRun, setTestRun] = useState<TestRunResult | null>(null);
  const [runningTests, setRunningTests] = useState(false);
  const [lastTestedCode, setLastTestedCode] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [prompt, setPrompt] = useState("");
  const [code, setCode] = useState(starterCode);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [view, setView] = useState<"home" | "challenges" | "workspace" | "results" | "profile">("home");
  const [candidateNav, setCandidateNav] = useState("Dashboard");
  const [attemptNotice, setAttemptNotice] = useState("");
  const [challengeSearch, setChallengeSearch] = useState("");
  const [challengeFilter, setChallengeFilter] = useState<"all" | "available" | "in-progress" | "completed">("all");
  const [remainingSeconds, setRemainingSeconds] = useState(35 * 60);
  const [activeTab, setActiveTab] = useState<"assistant" | "history">("assistant");
  const expiryRequestId = useRef<string | null>(null);
  const assessmentDeadline = useRef<number | null>(null);

  useEffect(() => {
    fetch("/api/auth/me")
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not verify your sign-in.");
        return (await response.json()) as { user: User | null };
      })
      .then((body) => {
        setUser(body.user);
      })
      .catch((caught: unknown) => {
        setAuthError(caught instanceof Error ? caught.message : "Could not connect to the API.");
      })
      .finally(() => setAuthLoading(false));

  }, []);

  useEffect(() => {
    if (!user || user.role !== "candidate") return;
    let active = true;
    fetch("/api/candidate/dashboard")
      .then(async (response) => {
        const body = await response.json() as {
          challenges?: Challenge[];
          results?: CandidateResult[];
          activeSession?: Session | null;
          error?: string;
        };
        if (!response.ok) throw new Error(body.error ?? "Could not load your candidate dashboard.");
        return body;
      })
      .then(async (body) => {
        if (!active) return;
        const assigned = body.challenges ?? [];
        setChallenges(assigned);
        setChallenge(assigned[0] ?? null);
        setResults(body.results ?? []);
        if (body.activeSession) {
          const response = await fetch(`/api/sessions/${body.activeSession.id}`);
          const details = await response.json() as { session?: Session; turns?: Turn[]; error?: string };
          if (!response.ok || !details.session) throw new Error(details.error ?? "Could not resume your assessment.");
          if (!active) return;
          setSession(details.session);
          setCode(details.session.code ?? starterCode);
          setTestRun(null);
          setLastTestedCode("");
          setTurns(details.turns ?? []);
          const startedAt = Date.parse(details.session.startedAt);
          const elapsed = Number.isFinite(startedAt) ? Math.floor((Date.now() - startedAt) / 1000) : 0;
          const duration = assigned.find((item) => item.id === details.session?.challengeId)?.timeLimitMinutes ?? 35;
          const secondsRemaining = Math.max(0, details.session.secondsRemaining ?? duration * 60 - elapsed);
          assessmentDeadline.current = Date.now() + secondsRemaining * 1000;
          setRemainingSeconds(secondsRemaining);
        }
      })
      .catch((caught: unknown) => {
        if (active) setError(caught instanceof Error ? caught.message : "Could not load your candidate dashboard.");
      });
    return () => { active = false; };
  }, [user]);

  useEffect(() => {
    if (view !== "results" || !user || user.role !== "candidate") return;
    let active = true;
    setResultsLoading(true);
    setError("");
    fetch("/api/candidate/results")
      .then(async (response) => {
        const body = await response.json() as { results?: CandidateResult[]; error?: string };
        if (!response.ok) throw new Error(body.error ?? "Could not load your latest results.");
        return body;
      })
      .then((body) => {
        if (active) setResults(body.results ?? []);
      })
      .catch((caught: unknown) => {
        if (active) setError(caught instanceof Error ? caught.message : "Could not load your latest results.");
      })
      .finally(() => {
        if (active) setResultsLoading(false);
      });
    return () => { active = false; };
  }, [user, view]);

  useEffect(() => {
    if (!session) return;
    const updateRemaining = () => {
      if (assessmentDeadline.current === null) return;
      setRemainingSeconds(Math.max(0, Math.ceil((assessmentDeadline.current - Date.now()) / 1000)));
    };
    const timer = window.setInterval(updateRemaining, 1000);
    window.addEventListener("focus", updateRemaining);
    document.addEventListener("visibilitychange", updateRemaining);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", updateRemaining);
      document.removeEventListener("visibilitychange", updateRemaining);
    };
  }, [session?.id]);

  useEffect(() => {
    if (!session || remainingSeconds > 0 || expiryRequestId.current === session.id) return;
    const sessionId = session.id;
    expiryRequestId.current = sessionId;
    let active = true;
    fetch(`/api/sessions/${sessionId}/expire`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    })
      .then(async (response) => {
        const body = await response.json() as { expired?: boolean; error?: string };
        if (response.status === 409) {
          if (active) {
            assessmentDeadline.current = Date.now() + 1000;
            setRemainingSeconds(1);
          }
          return false;
        }
        if (!response.ok || !body.expired) throw new Error(body.error ?? "Could not close the expired assessment.");
        return true;
      })
      .then((expired) => {
        if (!active || !expired) return;
        setSession(null);
        setTurns([]);
        setTestRun(null);
        setLastTestedCode("");
        setError("");
        assessmentDeadline.current = null;
        setAttemptNotice("Time expired. This session was recorded as an attempt. You can try the challenge again from My Challenges.");
        setCandidateNav("My Results");
        setView("results");
      })
      .catch((caught: unknown) => {
        if (!active) return;
        setError(caught instanceof Error ? caught.message : "Could not close the expired assessment.");
        assessmentDeadline.current = Date.now() + 5000;
        setRemainingSeconds(5);
      })
      .finally(() => {
        if (expiryRequestId.current === sessionId) expiryRequestId.current = null;
      });
    return () => { active = false; };
  }, [session?.id, remainingSeconds]);

  const tokensRemaining = Math.max(0, (session?.tokenBudget ?? 6000) - (session?.tokensUsed ?? 0));
  const tokenPercent = Math.min(
    100,
    Math.round(((session?.tokensUsed ?? 0) / (session?.tokenBudget ?? 6000)) * 100),
  );
  const timeLabel = useMemo(() => {
    const minutes = Math.floor(remainingSeconds / 60).toString().padStart(2, "0");
    const seconds = (remainingSeconds % 60).toString().padStart(2, "0");
    return `${minutes}:${seconds}`;
  }, [remainingSeconds]);
  const completedResults = results.filter((result) => result.status === "submitted");
  const scoredResults = results.filter((result) => result.promptQuality != null);
  const averageScore = scoredResults.length
    ? Math.round(scoredResults.reduce((total, result) => total + (result.promptQuality ?? 0) + (result.promptImprovement ?? 0) + (result.testCases ?? 0) + (result.debugTestCases ?? 0), 0) / scoredResults.length)
    : null;
  const activeChallenge = session
    ? challenges.find((item) => item.id === session.challengeId) ?? challenge
    : challenge;
  const completedChallengeIds = new Set(results.filter((result) => result.status === "submitted").map((result) => result.challengeId));
  const getChallengeStatus = (item: Challenge) => session?.challengeId === item.id
    ? "in-progress"
    : completedChallengeIds.has(item.id) ? "completed" : "available";
  const challengeFilterCounts = {
    all: challenges.length,
    available: challenges.filter((item) => getChallengeStatus(item) === "available").length,
    "in-progress": challenges.filter((item) => getChallengeStatus(item) === "in-progress").length,
    completed: challenges.filter((item) => getChallengeStatus(item) === "completed").length,
  };
  const filteredChallenges = challenges.filter((item) => {
    const query = challengeSearch.trim().toLowerCase();
    const matchesSearch = !query || [item.title, item.statement, item.language, ...(item.languages ?? [])]
      .some((value) => value.toLowerCase().includes(query));
    return matchesSearch && (challengeFilter === "all" || getChallengeStatus(item) === challengeFilter);
  });
  const recordedTokens = results.reduce((total, result) => total + result.tokensUsed, 0);
  const totalTokensUsed = recordedTokens + (session && !results.some((result) => result.sessionId === session.id) ? session.tokensUsed : 0);
  const activeSessionTokenPercent = session?.tokenBudget
    ? Math.min(100, Math.round((session.tokensUsed / session.tokenBudget) * 100))
    : 0;
  const greeting = new Date().getHours() < 12 ? "Good morning" : new Date().getHours() < 18 ? "Good afternoon" : "Good evening";

  async function submitAuth(values: { name?: string; email: string; password: string }) {
    if (authSubmitting) return;
    setAuthSubmitting(true);
    setAuthError("");
    try {
      const response = await fetch(`/api/auth/${authMode === "signup" ? "signup" : "login"}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const body = (await response.json()) as { user?: User; error?: string };
      if (!response.ok || !body.user) throw new Error(body.error ?? "Could not authenticate.");
      setUser(body.user);
    } catch (caught) {
      setAuthError(caught instanceof Error ? caught.message : "Could not authenticate.");
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function signOut() {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      setUser(null);
      setSession(null);
      setTurns([]);
      setCandidateNav("Dashboard");
      setView("home");
    }
  }

  async function startChallenge(selectedChallenge = challenge) {
    if (!selectedChallenge || loading) return;
    setChallenge(selectedChallenge);
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challengeId: selectedChallenge.id }),
      });
      const body = (await response.json()) as { session?: Session; error?: string };
      if (!response.ok || !body.session) throw new Error(body.error ?? "Could not start session.");
      setSession(body.session);
      setTurns([]);
      setCode(starterCode);
      setTestRun(null);
      setLastTestedCode("");
      const secondsRemaining = selectedChallenge.timeLimitMinutes * 60;
      assessmentDeadline.current = Date.now() + secondsRemaining * 1000;
      setRemainingSeconds(secondsRemaining);
      setView("workspace");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not start session.");
    } finally {
      setLoading(false);
    }
  }

  async function sendPrompt() {
    if (!session || !prompt.trim() || loading) return;
    const userPrompt = prompt.trim();
    const errorContext = getWorkspaceErrorContext(testRun, error);
    const promptLimit = Math.max(0, 4000 - userPrompt.length);
    const boundedErrorContext = errorContext.slice(0, promptLimit);
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/sessions/${session.id}/assist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: userPrompt, workspaceError: boundedErrorContext, code }),
      });
      const body = (await response.json()) as {
        turn?: Turn;
        tokensUsed?: number;
        error?: string;
      };
      if (!response.ok || !body.turn) throw new Error(body.error ?? "Assistant request failed.");
      setTurns((current) => [...current, body.turn!]);
      setSession((current) =>
        current ? { ...current, tokensUsed: body.tokensUsed ?? current.tokensUsed } : current,
      );
      if (!code.trim() || code === starterCode) setCode(starterCode);
      setPrompt("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Assistant request failed.");
    } finally {
      setLoading(false);
    }
  }

  async function submitSolution() {
    if (!session || loading) return;
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/sessions/${session.id}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const body = await response.json() as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Could not submit assessment.");
      setSession(null);
      setView("results");
      assessmentDeadline.current = null;
      setError("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not submit assessment.");
    } finally {
      setLoading(false);
    }
  }

  async function runTests() {
    if (!session || runningTests || loading) return;
    setRunningTests(true);
    setError("");
    try {
      const response = await fetch(`/api/sessions/${session.id}/run-tests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const body = await response.json() as TestRunResult & { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Test execution failed.");
      setTestRun(body);
      setLastTestedCode(body.phase === "debug" && body.passed ? code : "");
      if (body.injectedCode) setCode(body.injectedCode);
      setSession((current) => current ? {
        ...current,
        code: body.injectedCode ?? code,
        bugInjected: body.bugInjected ? 1 : current.bugInjected,
      } : current);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Test execution failed.");
    } finally {
      setRunningTests(false);
    }
  }

  useEffect(() => {
    if (!session || view !== "workspace" || user?.role !== "candidate") return;
    const timer = window.setTimeout(() => {
      fetch(`/api/sessions/${session.id}/code`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      }).then(async (response) => {
        if (!response.ok) {
          const body = await response.json() as { error?: string };
          throw new Error(body.error ?? "Autosave failed.");
        }
      }).catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Autosave failed. Check your connection.");
      });
    }, 700);
    return () => window.clearTimeout(timer);
  }, [code, session, user, view]);

  function selectCandidateNav(item: string) {
    setCandidateNav(item);
    if (item === "Dashboard") {
      setView("home");
    } else if (item === "My Challenges") {
      setError("");
      setView("challenges");
    } else if (item === "Coding Workspace") {
      const sessionChallenge = session && challenges.find((candidateChallenge) => candidateChallenge.id === session.challengeId);
      if (session && sessionChallenge) {
        setChallenge(sessionChallenge);
        setView("workspace");
      } else if (challenge) {
        void startChallenge();
      }
    } else if (item === "My Results") {
      setView("results");
    } else if (item === "Profile") {
      setView("profile");
    } else if (item === "Logout") {
      void signOut();
    }
  }

  if (authLoading) return <AuthLoading />;
  if (!user) {
    return (
      <AuthPage
        mode={authMode}
        error={authError}
        loading={authSubmitting}
        onModeChange={(mode) => {
          setAuthMode(mode);
          setAuthError("");
        }}
        onSubmit={submitAuth}
      />
    );
  }

  if (user.role === "admin") return <AdminDashboard user={user} onSignOut={signOut} />;

  if (view === "challenges") {
    const challengeFilters = [
      { id: "all", label: "All challenges" },
      { id: "available", label: "Available" },
      { id: "in-progress", label: "In progress" },
      { id: "completed", label: "Completed" },
    ] as const;
    return (
      <div className="app-shell">
        <Sidebar active={candidateNav} challengeCount={challenges.length} onSelect={selectCandidateNav} />
        <main className="main-area">
          <TopBar />
          <div className="page-content candidate-challenges-page">
            <header className="candidate-challenges-heading">
              <div>
                <div className="eyebrow"><span className="eyebrow-dot" /> CHALLENGE LIBRARY</div>
                <h1>My Challenges</h1>
                <p>Explore your coding assessments, track progress, and choose what to work on next.</p>
              </div>
              <div className="candidate-library-count"><Code2 size={17} /><strong>{formatNumber(challenges.length)}</strong><span>challenges available</span></div>
            </header>

            {error && <div className="alert error-alert"><CircleHelp size={17} />{error}</div>}

            {session && activeChallenge && <section className="candidate-active-challenge">
              <div className="candidate-active-challenge-icon"><Play size={17} fill="currentColor" /></div>
              <div className="candidate-active-challenge-copy">
                <span>ASSESSMENT IN PROGRESS</span>
                <strong>{activeChallenge.title}</strong>
                <small>{timeLabel} remaining · {formatNumber(Math.max(0, session.tokenBudget - session.tokensUsed))} tokens remaining</small>
              </div>
              <button className="button candidate-active-challenge-button" onClick={() => { setChallenge(activeChallenge); setView("workspace"); }}>
                Continue assessment <ArrowRight size={15} />
              </button>
            </section>}

            <div className="candidate-library-stats">
              <article><span>Total challenges</span><strong>{formatNumber(challengeFilterCounts.all)}</strong></article>
              <article><span>Available to start</span><strong>{formatNumber(challengeFilterCounts.available)}</strong></article>
              <article><span>Completed</span><strong>{formatNumber(challengeFilterCounts.completed)}</strong></article>
            </div>

            <section className="candidate-library-panel">
              <div className="candidate-library-toolbar">
                <label className="candidate-library-search">
                  <Search size={17} />
                  <input value={challengeSearch} onChange={(event) => setChallengeSearch(event.target.value)} placeholder="Search challenges, languages, or keywords" aria-label="Search challenges" />
                  {challengeSearch && <button type="button" onClick={() => setChallengeSearch("")} aria-label="Clear challenge search"><X size={15} /></button>}
                </label>
                <div className="candidate-library-filters" role="group" aria-label="Filter challenges">
                  {challengeFilters.map(({ id, label }) => <button key={id} type="button" className={challengeFilter === id ? "active" : ""} aria-pressed={challengeFilter === id} onClick={() => setChallengeFilter(id)}>
                    {label}<span>{challengeFilterCounts[id]}</span>
                  </button>)}
                </div>
              </div>

              {filteredChallenges.length ? <div className="candidate-library-grid">
                {filteredChallenges.map((item) => {
                  const status = getChallengeStatus(item);
                  const isInProgress = status === "in-progress";
                  const isCompleted = status === "completed";
                  const lockedBySession = Boolean(session && !isInProgress);
                  const attemptCount = results.filter((result) => result.challengeId === item.id).length;
                  return <article className={`candidate-library-card${isInProgress ? " active" : ""}`} key={item.id}>
                    <div className="candidate-library-card-top">
                      <span className={`candidate-library-status ${status}`}>{isInProgress ? "In progress" : isCompleted ? "Completed" : "Available"}</span>
                      <span className="candidate-library-difficulty">{item.difficulty ?? "Challenge"}</span>
                    </div>
                    <h2>{item.title}</h2>
                    <p>{item.statement}</p>
                    <div className="candidate-library-meta">
                      <span><FileCode2 size={15} />{item.languages?.join(", ") ?? item.language}</span>
                      <span><Clock3 size={15} />{item.timeLimitMinutes} min</span>
                      <span><Check size={15} />{item.publicTestCount ?? item.testCount} tests</span>
                      <span><Gauge size={15} />{formatNumber(item.tokenBudget)} tokens</span>
                      <span><History size={15} />{attemptCount} {attemptCount === 1 ? "attempt" : "attempts"}</span>
                    </div>
                    {lockedBySession && <small className="candidate-library-lock-note">Complete your active assessment before starting another.</small>}
                    <button className="candidate-library-action" type="button" disabled={lockedBySession || loading} onClick={() => {
                      if (isInProgress) {
                        setChallenge(item);
                        setView("workspace");
                      } else {
                        void startChallenge(item);
                      }
                    }}>
                      {loading ? <LoaderCircle className="spin" size={16} /> : isInProgress ? <ArrowRight size={16} /> : <Play size={14} fill="currentColor" />}
                      {loading ? "Starting…" : isInProgress ? "Continue assessment" : isCompleted ? "Retake challenge" : "Start challenge"}
                    </button>
                  </article>;
                })}
              </div> : <div className="candidate-dashboard-empty candidate-library-empty">
                <Code2 size={23} />
                <strong>{challenges.length ? "No challenges match these filters" : "No challenges available yet"}</strong>
                <span>{challenges.length ? "Try another search or status filter." : "Published challenges will appear here when they are assigned to your account."}</span>
                {challenges.length > 0 && (challengeSearch || challengeFilter !== "all") && <button type="button" onClick={() => { setChallengeSearch(""); setChallengeFilter("all"); }}>Clear filters</button>}
              </div>}
            </section>
            <footer className="page-footer"><span>CODE MASTER Assessment</span><span>Choose a challenge. Make your next move count.</span></footer>
          </div>
        </main>
      </div>
    );
  }

  if (view === "results") return (
    <CandidateResultsPage
      user={user}
      results={results}
      loading={resultsLoading}
      error={error}
      notice={attemptNotice}
      hasActiveSession={Boolean(session)}
      onBack={() => { setAttemptNotice(""); setError(""); setCandidateNav("Dashboard"); setView("home"); }}
      onSignOut={signOut}
      onBrowseChallenges={() => { setAttemptNotice(""); setCandidateNav("My Challenges"); setView("challenges"); }}
      onRetry={(challengeId) => {
        const selectedChallenge = challenges.find((item) => item.id === challengeId);
        if (selectedChallenge) {
          setCandidateNav("Dashboard");
          setAttemptNotice("");
          void startChallenge(selectedChallenge);
        } else {
          setCandidateNav("My Challenges");
          setView("challenges");
        }
      }}
      onContinue={(challengeId) => {
        const activeChallenge = challenges.find((item) => item.id === challengeId);
        if (session?.challengeId === challengeId && activeChallenge) {
          setChallenge(activeChallenge);
          setView("workspace");
        } else {
          setCandidateNav("My Challenges");
          setView("challenges");
        }
      }}
    />
  );
  if (view === "profile") return (
    <CandidateProfilePage
      user={user}
      results={results}
      challengeCount={challenges.length}
      session={session}
      activeChallenge={activeChallenge}
      timeLabel={timeLabel}
      totalTokens={totalTokensUsed}
      onBack={() => { setCandidateNav("Dashboard"); setView("home"); }}
      onSignOut={signOut}
      onBrowseChallenges={() => { setCandidateNav("My Challenges"); setView("challenges"); }}
      onBrowseResults={() => { setCandidateNav("My Results"); setView("results"); }}
      onContinue={() => { if (activeChallenge) setChallenge(activeChallenge); setView("workspace"); }}
    />
  );

  if (view === "workspace" && challenge && session) {
    return (
      <Workspace
        challenge={challenge}
        session={session}
        turns={turns}
        prompt={prompt}
        code={code}
        loading={loading}
        error={error}
        timeLabel={timeLabel}
        remainingSeconds={remainingSeconds}
        tokenPercent={tokenPercent}
        tokensRemaining={tokensRemaining}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        setPrompt={setPrompt}
        setCode={setCode}
        sendPrompt={sendPrompt}
        onBack={() => setView("home")}
        onSignOut={signOut}
        onSubmit={submitSolution}
        testRun={testRun}
        canSubmit={testRun?.phase === "debug" && testRun.passed && lastTestedCode === code}
        runningTests={runningTests}
        onRunTests={runTests}
      />
    );
  }

  return (
    <div className="app-shell">
      <Sidebar active={candidateNav} challengeCount={challenges.length} onSelect={selectCandidateNav} />
      <main className="main-area">
        <TopBar />
        <div className="page-content candidate-dashboard-content">
          <div className="welcome-row">
            <div>
              <div className="eyebrow"><span className="eyebrow-dot" /> CANDIDATE DASHBOARD</div>
              <h1>{greeting} <span className="wave">✦</span></h1>
              <p className="welcome-copy">Your assessments, progress, and AI token usage in one place.</p>
            </div>
          </div>

          {error && <div className="alert error-alert"><CircleHelp size={17} />{error}</div>}

          <div className="candidate-dashboard-stats">
            <article className="candidate-dashboard-stat"><div className="candidate-stat-icon violet"><Code2 size={18} /></div><div><span>Available challenges</span><strong>{formatNumber(challenges.length)}</strong><small>Published for you</small></div></article>
            <article className="candidate-dashboard-stat"><div className="candidate-stat-icon green"><Check size={18} /></div><div><span>Completed</span><strong>{formatNumber(completedResults.length)}</strong><small>Submitted assessments</small></div></article>
            <article className="candidate-dashboard-stat"><div className="candidate-stat-icon blue"><Gauge size={18} /></div><div><span>Average score</span><strong>{averageScore === null ? "—" : `${averageScore}/100`}</strong><small>{formatNumber(scoredResults.length)} scored assessments</small></div></article>
            <article className="candidate-dashboard-stat"><div className="candidate-stat-icon amber"><MessageSquareText size={18} /></div><div><span>AI tokens used</span><strong>{formatNumber(totalTokensUsed)}</strong><small>Across your sessions</small></div></article>
          </div>

          <section className="candidate-dashboard-focus">
            <div className="candidate-focus-copy">
              <div className="candidate-focus-eyebrow"><span className={session ? "active" : ""} />{session ? "ASSESSMENT IN PROGRESS" : "YOUR NEXT CHALLENGE"}</div>
              <h2>{session ? "Continue your assessment" : activeChallenge?.title ?? "No challenge available right now"}</h2>
              <p>{session
                ? `Your work on ${activeChallenge?.title ?? "this assessment"} is saved. Continue from your coding workspace.`
                : activeChallenge?.statement ?? "Published challenges will appear here when they are made available by your administrator."}</p>
              <div className="candidate-focus-tags">{activeChallenge && <><span>{activeChallenge.difficulty ?? "Coding challenge"}</span><span>{activeChallenge.languages?.join(", ") ?? activeChallenge.language}</span><span>{formatNumber(activeChallenge.publicTestCount ?? activeChallenge.testCount)} public tests</span></>}</div>
              <button className="button candidate-focus-button" onClick={() => {
                if (session && activeChallenge) {
                  setChallenge(activeChallenge);
                  setView("workspace");
                } else {
                  void startChallenge();
                }
              }} disabled={(!session && !activeChallenge) || loading}>
                {loading ? <LoaderCircle className="spin" size={17} /> : session ? <ArrowRight size={17} /> : <Play size={16} fill="currentColor" />}
                {loading ? "Starting…" : session ? "Continue assessment" : "Start assessment"}
              </button>
            </div>
            <aside className="candidate-focus-side">
              {session ? <>
                <div className="candidate-focus-side-heading"><Clock3 size={17} /><div><strong>Session at a glance</strong><span>Live assessment status</span></div></div>
                <div className="candidate-live-time"><span>Time remaining</span><strong>{timeLabel}</strong></div>
                <div className="candidate-token-meter"><div><span>AI token budget</span><strong>{formatNumber(session.tokensUsed)} / {formatNumber(session.tokenBudget)}</strong></div><div className="candidate-token-track" role="progressbar" aria-label="Session token budget used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={activeSessionTokenPercent}><span style={{ width: `${activeSessionTokenPercent}%` }} /></div><small>{formatNumber(Math.max(0, session.tokenBudget - session.tokensUsed))} tokens remaining</small></div>
              </> : activeChallenge ? <>
                <div className="candidate-focus-side-heading"><Sparkles size={17} /><div><strong>Challenge details</strong><span>Plan your assessment time</span></div></div>
                <div className="candidate-focus-facts"><span><Clock3 size={16} /><small>Time limit</small><strong>{activeChallenge.timeLimitMinutes} min</strong></span><span><Gauge size={16} /><small>Token budget</small><strong>{formatNumber(activeChallenge.tokenBudget)}</strong></span><span><FileCode2 size={16} /><small>Language</small><strong>{activeChallenge.languages?.join(", ") ?? activeChallenge.language}</strong></span></div>
                <p className="candidate-focus-tip">Ask focused questions, run tests early, and use the failing cases to guide your next prompt.</p>
              </> : <div className="candidate-no-challenge"><Code2 size={22} /><strong>Nothing to start yet</strong><span>Check back when a challenge is published.</span></div>}
            </aside>
          </section>

          <div className="candidate-dashboard-main-grid">
            <div className="candidate-dashboard-primary">
              <section className="candidate-dashboard-section" id="my-challenges">
                <div className="candidate-section-heading"><div><h2>My challenges</h2><p>Choose a challenge and start when you are ready.</p></div><button className="text-button" onClick={() => { setCandidateNav("My Challenges"); setView("challenges"); }}>Browse all <ArrowRight size={15} /></button></div>
                {challenges.length ? <div className="candidate-challenge-grid">{challenges.map((item) => {
                  const isCurrent = item.id === activeChallenge?.id;
                  const isSelected = item.id === challenge?.id;
                  const disabled = Boolean(session && item.id !== session.challengeId);
                  return <button type="button" className={`candidate-dashboard-challenge${isSelected ? " selected" : ""}${isCurrent && session ? " in-progress" : ""}`} key={item.id} aria-pressed={isSelected} disabled={disabled} onClick={() => setChallenge(item)}>
                    <div className="candidate-challenge-card-top"><span className={`candidate-challenge-state${isCurrent && session ? " live" : ""}`}>{isCurrent && session ? "In progress" : isSelected ? "Selected" : "Available"}</span><span>{item.difficulty ?? "Challenge"}</span></div>
                    <h3>{item.title}</h3><p>{item.statement}</p>
                    <div className="candidate-challenge-card-meta"><span><Clock3 size={14} />{item.timeLimitMinutes} min</span><span><FileCode2 size={14} />{item.publicTestCount ?? item.testCount} tests</span><span><Gauge size={14} />{formatNumber(item.tokenBudget)} tokens</span></div>
                  </button>;
                })}</div> : <div className="candidate-dashboard-empty"><Code2 size={22} /><strong>No challenges published</strong><span>Your administrator’s published challenges will appear here.</span></div>}
              </section>

              <section className="candidate-dashboard-section candidate-recent-section">
                <div className="candidate-section-heading"><div><h2>Recent activity</h2><p>Your latest assessment outcomes and saved feedback.</p></div><button className="text-button" onClick={() => { setCandidateNav("My Results"); setView("results"); }}>View all results <ArrowRight size={15} /></button></div>
                {results.length ? <div className="candidate-recent-list">{results.slice(0, 4).map((result) => {
                  const score = result.promptQuality == null ? null : result.promptQuality + (result.promptImprovement ?? 0) + (result.testCases ?? 0) + (result.debugTestCases ?? 0);
                  return <article className="candidate-recent-item" key={result.sessionId}><div className="candidate-recent-icon"><FileCode2 size={17} /></div><div className="candidate-recent-copy"><div><strong>{result.challengeTitle}</strong><span className={`candidate-result-status ${result.status === "submitted" ? "complete" : "pending"}`}>{result.status === "submitted" ? "Completed" : result.status.replaceAll("_", " ")}</span></div><small>{formatNumber(result.tokensUsed)} tokens used{result.feedback ? " · Reviewer feedback received" : ""}</small></div><strong className="candidate-recent-score">{score === null ? "Pending" : `${score}/100`}</strong></article>;
                })}</div> : <div className="candidate-dashboard-empty compact"><MessageSquareText size={20} /><strong>No recent assessments</strong><span>Start a challenge to see your activity here.</span></div>}
              </section>
            </div>

            <aside className="candidate-dashboard-guide">
              <div className="candidate-guide-heading"><div className="candidate-guide-icon"><Lightbulb size={18} /></div><div><h2>Assessment roadmap</h2><p>A focused workflow helps you make progress.</p></div></div>
              <ol className="candidate-roadmap">
                <li><span>01</span><div><strong>Understand the task</strong><small>Check the requirements and think through edge cases.</small></div></li>
                <li><span>02</span><div><strong>Prompt with intent</strong><small>Ask one specific question and avoid repeating context.</small></div></li>
                <li><span>03</span><div><strong>Run the tests</strong><small>Use execution feedback to target your next revision.</small></div></li>
                <li><span>04</span><div><strong>Debug and submit</strong><small>Fix the injected bug, pass the debug tests, then submit.</small></div></li>
              </ol>
              <div className="candidate-token-guidance"><Gauge size={16} /><p><strong>Make every token count.</strong> Keep prompts concise and include only details relevant to the problem you are solving.</p></div>
            </aside>
          </div>
          <footer className="page-footer"><span>CODE MASTER Assessment</span><span>Think deeply. Build intelligently.</span></footer>
        </div>
      </main>
    </div>
  );
}

function CandidateResultsPage({
  user,
  results,
  loading,
  error,
  notice,
  hasActiveSession,
  onBack,
  onSignOut,
  onBrowseChallenges,
  onRetry,
  onContinue,
}: {
  user: User;
  results: CandidateResult[];
  loading: boolean;
  error: string;
  notice: string;
  hasActiveSession: boolean;
  onBack: () => void;
  onSignOut: () => void;
  onBrowseChallenges: () => void;
  onRetry: (challengeId: string) => void;
  onContinue: (challengeId: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "submitted" | "expired" | "in_progress">("all");
  const scoreFor = (result: CandidateResult) => result.promptQuality == null
    ? null
    : result.promptQuality + (result.promptImprovement ?? 0) + (result.testCases ?? 0) + (result.debugTestCases ?? 0);
  const submittedCount = results.filter((result) => result.status === "submitted").length;
  const expiredCount = results.filter((result) => result.status === "expired").length;
  const scoredResults = results.filter((result) => result.status === "submitted").map(scoreFor).filter((score): score is number => score !== null);
  const averageScore = scoredResults.length
    ? Math.round(scoredResults.reduce((sum, score) => sum + score, 0) / scoredResults.length)
    : null;
  const totalTokens = results.reduce((sum, result) => sum + result.tokensUsed, 0);
  const resultCounts = {
    all: results.length,
    submitted: submittedCount,
    expired: expiredCount,
    in_progress: results.filter((result) => result.status === "in_progress").length,
  };
  const filters = [
    { id: "all", label: "All attempts" },
    { id: "submitted", label: "Submitted" },
    { id: "in_progress", label: "In progress" },
    { id: "expired", label: "Timed out" },
  ] as const;
  const filteredResults = results.filter((result) => {
    const matchesStatus = statusFilter === "all" || result.status === statusFilter;
    const matchesSearch = `${result.challengeTitle} ${result.status}`.toLowerCase().includes(search.trim().toLowerCase());
    return matchesStatus && matchesSearch;
  });

  return (
    <CandidateSimplePage user={user} title="My Results" wide onBack={onBack} onSignOut={onSignOut}>
      <div className="candidate-results-page">
        <header className="candidate-results-heading">
          <div>
            <p>Review your assessment history, scores, and reviewer feedback.</p>
            <span><ShieldCheck size={14} /> Your attempts and results are private to your account.</span>
          </div>
          <button type="button" className="button candidate-results-browse" onClick={onBrowseChallenges}>Browse challenges <ArrowRight size={15} /></button>
        </header>

        {notice && <div className="candidate-attempt-notice"><Clock3 size={17} /><span>{notice}</span><button type="button" onClick={onBrowseChallenges}>View challenges</button></div>}
        {error && <div className="admin-alert admin-alert-error candidate-results-error">{error}</div>}

        <div className="candidate-results-metrics">
          <article><span>Total attempts</span><strong>{formatNumber(results.length)}</strong><small>Across all challenges</small></article>
          <article><span>Submitted</span><strong>{formatNumber(submittedCount)}</strong><small>Completed assessments</small></article>
          <article><span>Timed out</span><strong>{formatNumber(expiredCount)}</strong><small>Attempts recorded</small></article>
          <article><span>Average score</span><strong>{averageScore === null ? "—" : `${averageScore}`}</strong><small>{averageScore === null ? "No scored attempts yet" : "Out of 100 points"}</small></article>
          <article><span>AI tokens used</span><strong>{formatNumber(totalTokens)}</strong><small>Across all attempts</small></article>
        </div>

        <section className="candidate-results-panel">
          <div className="candidate-results-panel-heading">
            <div><h2>Assessment history</h2><p>Scores and test evidence for each attempt.</p></div>
            <label className="candidate-results-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search challenges" aria-label="Search assessment history" /></label>
          </div>
          <div className="candidate-results-filters" role="group" aria-label="Filter results by status">
            {filters.map(({ id, label }) => <button key={id} type="button" className={statusFilter === id ? "active" : ""} aria-pressed={statusFilter === id} onClick={() => setStatusFilter(id)}>{label}<span>{resultCounts[id]}</span></button>)}
          </div>

          {loading ? <div className="candidate-results-empty"><LoaderCircle className="spin" size={22} /><strong>Loading your results</strong><span>Your latest attempts are on the way.</span></div>
            : filteredResults.length ? <div className="candidate-results-list">
              {filteredResults.map((result) => {
                const total = scoreFor(result);
                const isExpired = result.status === "expired";
                const isSubmitted = result.status === "submitted";
                const isCurrentSession = result.status === "in_progress" && hasActiveSession;
                const attemptCount = results.filter((item) => item.challengeId === result.challengeId).length;
                const statusLabel = isExpired ? "Timed out" : isSubmitted ? "Submitted" : "In progress";
                const scoreParts = [
                  { label: "Prompt quality", value: result.promptQuality, max: 40 },
                  { label: "Prompt improvement", value: result.promptImprovement, max: 10 },
                  { label: "Test cases", value: result.testCases, max: 30 },
                  { label: "Debug tests", value: result.debugTestCases, max: 20 },
                ];
                const usagePercent = result.tokenBudget > 0 ? Math.min(100, Math.round(result.tokensUsed / result.tokenBudget * 100)) : 0;
                return <article className={`candidate-result-entry${isExpired ? " expired" : ""}`} key={result.sessionId}>
                  <div className="candidate-result-entry-heading">
                    <div className="candidate-result-entry-title">
                      <span className={`candidate-result-status ${isSubmitted ? "complete" : isExpired ? "timed-out" : "pending"}`}>{statusLabel}</span>
                      <h3>{result.challengeTitle}</h3>
                      <p>Attempt history: {attemptCount} {attemptCount === 1 ? "attempt" : "attempts"} · Started {formatCandidateDate(result.startedAt)}</p>
                    </div>
                    <div className="candidate-result-score">
                      <strong>{total === null ? "—" : `${total}`}</strong>
                      <span>{total === null ? "Score pending" : isExpired ? "Partial score / 100" : "Score / 100"}</span>
                    </div>
                  </div>

                  <div className="candidate-result-detail-grid">
                    <div className="candidate-result-breakdown">
                      <div className="candidate-result-subheading"><strong>Score breakdown</strong><span>Rubric total: 100 points</span></div>
                      {scoreParts.map((part) => {
                        const value = part.value ?? 0;
                        const width = Math.min(100, Math.max(0, value / part.max * 100));
                        return <div className="candidate-score-part" key={part.label}>
                          <div><span>{part.label}</span><strong>{part.value == null ? "—" : `${part.value}/${part.max}`}</strong></div>
                          <div className="candidate-score-track" role="progressbar" aria-label={part.label} aria-valuemin={0} aria-valuemax={part.max} aria-valuenow={value}><span style={{ width: `${width}%` }} /></div>
                        </div>;
                      })}
                    </div>
                    <div className="candidate-result-usage">
                      <div className="candidate-result-subheading"><strong>AI usage</strong><span>{formatNumber(result.tokensUsed)} / {formatNumber(result.tokenBudget)} tokens</span></div>
                      <div className="candidate-usage-track" role="progressbar" aria-label="AI token budget used" aria-valuemin={0} aria-valuemax={result.tokenBudget} aria-valuenow={Math.min(result.tokensUsed, result.tokenBudget)}><span style={{ width: `${usagePercent}%` }} /></div>
                      <p>{usagePercent}% of the challenge token budget used</p>
                      {result.feedback && <div className="candidate-result-feedback"><strong><MessageSquareText size={14} /> Reviewer feedback</strong><p>{result.feedback}</p></div>}
                    </div>
                  </div>

                  <div className="candidate-result-entry-footer">
                    <span>{isSubmitted ? `Submitted ${formatCandidateDate(result.submittedAt ?? result.startedAt)}` : isExpired ? `Timed out ${formatCandidateDate(result.submittedAt ?? result.startedAt)} · attempt counted` : "Assessment is still active"}</span>
                    {isCurrentSession && <button type="button" onClick={() => onContinue(result.challengeId)}>Continue assessment <ArrowRight size={14} /></button>}
                    {!hasActiveSession && (isExpired || isSubmitted) && <button type="button" onClick={() => onRetry(result.challengeId)}>{isExpired ? "Retry challenge" : "Retake challenge"} <ArrowRight size={14} /></button>}
                  </div>
                </article>;
              })}
            </div> : <div className="candidate-results-empty"><FileCode2 size={23} /><strong>{results.length ? "No attempts match your filters" : "No assessment attempts yet"}</strong><span>{results.length ? "Try a different search or status filter." : "Choose a challenge to create your first attempt."}</span>{results.length > 0 && <button type="button" onClick={() => { setSearch(""); setStatusFilter("all"); }}>Clear filters</button>}</div>}
        </section>
      </div>
    </CandidateSimplePage>
  );
}

function CandidateProfilePage({
  user,
  results,
  challengeCount,
  session,
  activeChallenge,
  timeLabel,
  totalTokens,
  onBack,
  onSignOut,
  onBrowseChallenges,
  onBrowseResults,
  onContinue,
}: {
  user: User;
  results: CandidateResult[];
  challengeCount: number;
  session: Session | null;
  activeChallenge: Challenge | null;
  timeLabel: string;
  totalTokens: number;
  onBack: () => void;
  onSignOut: () => void;
  onBrowseChallenges: () => void;
  onBrowseResults: () => void;
  onContinue: () => void;
}) {
  const submittedCount = results.filter((result) => result.status === "submitted").length;
  const expiredCount = results.filter((result) => result.status === "expired").length;
  const scoredResults = results.filter((result) => result.status === "submitted" && result.promptQuality != null);
  const averageScore = scoredResults.length
    ? Math.round(scoredResults.reduce((total, result) => total + (result.promptQuality ?? 0) + (result.promptImprovement ?? 0) + (result.testCases ?? 0) + (result.debugTestCases ?? 0), 0) / scoredResults.length)
    : null;
  const recentResults = results.slice(0, 3);

  return (
    <CandidateSimplePage user={user} title="Profile" wide onBack={onBack} onSignOut={onSignOut}>
      <div className="candidate-profile-page">
        <section className="candidate-profile-hero">
          <div className="candidate-profile-avatar">{getInitials(user.name)}</div>
          <div className="candidate-profile-identity">
            <span>YOUR CANDIDATE ACCOUNT</span>
            <h2>{user.name}</h2>
            <p>{user.email}</p>
            <div className="candidate-profile-badges"><span><Check size={12} /> Active account</span><span>Candidate</span></div>
          </div>
          <button type="button" className="button candidate-profile-primary" onClick={onBrowseChallenges}>Explore challenges <ArrowRight size={15} /></button>
        </section>

        <section className="candidate-profile-metrics" aria-label="Assessment overview">
          <article><div className="candidate-profile-metric-icon violet"><History size={17} /></div><div><span>Total attempts</span><strong>{formatNumber(results.length)}</strong><small>{expiredCount} timed out</small></div></article>
          <article><div className="candidate-profile-metric-icon green"><Check size={17} /></div><div><span>Submitted</span><strong>{formatNumber(submittedCount)}</strong><small>Completed assessments</small></div></article>
          <article><div className="candidate-profile-metric-icon blue"><Gauge size={17} /></div><div><span>Average score</span><strong>{averageScore === null ? "—" : `${averageScore}/100`}</strong><small>{scoredResults.length} scored attempts</small></div></article>
          <article><div className="candidate-profile-metric-icon amber"><MessageSquareText size={17} /></div><div><span>AI tokens</span><strong>{formatNumber(totalTokens)}</strong><small>Across your attempts</small></div></article>
        </section>

        <div className="candidate-profile-grid">
          <div className="candidate-profile-main">
            <section className="candidate-profile-card">
              <div className="candidate-profile-section-heading"><div className="candidate-profile-section-icon"><UserRound size={17} /></div><div><h2>Account details</h2><p>Your candidate identity and account access.</p></div></div>
              <dl className="candidate-profile-details">
                <div><dt>Full name</dt><dd>{user.name}</dd></div>
                <div><dt>Email address</dt><dd>{user.email}</dd></div>
                <div><dt>Account type</dt><dd>Candidate</dd></div>
                <div><dt>Account status</dt><dd><span className="candidate-profile-active"><i /> Active</span></dd></div>
              </dl>
            </section>

            <section className="candidate-profile-card">
              <div className="candidate-profile-section-heading candidate-profile-activity-heading">
                <div><h2>Recent assessment activity</h2><p>Your latest attempts and outcomes.</p></div>
                <button type="button" className="text-button" onClick={onBrowseResults}>View results <ArrowRight size={14} /></button>
              </div>
              {recentResults.length ? <div className="candidate-profile-activity-list">{recentResults.map((result) => {
                const total = result.promptQuality == null ? null
                  : result.promptQuality + (result.promptImprovement ?? 0) + (result.testCases ?? 0) + (result.debugTestCases ?? 0);
                const status = result.status === "submitted" ? "Submitted" : result.status === "expired" ? "Timed out" : "In progress";
                return <article className="candidate-profile-activity" key={result.sessionId}>
                  <div className="candidate-profile-activity-icon"><FileCode2 size={16} /></div>
                  <div className="candidate-profile-activity-copy"><strong>{result.challengeTitle}</strong><span>{status} · {formatNumber(result.tokensUsed)} tokens</span></div>
                  <strong className="candidate-profile-activity-score">{total === null ? "—" : `${total}/100`}</strong>
                </article>;
              })}</div> : <div className="candidate-profile-empty"><FileCode2 size={19} /><span>No assessment activity yet.</span><button type="button" onClick={onBrowseChallenges}>Find your first challenge</button></div>}
            </section>
          </div>

          <aside className="candidate-profile-side">
            <section className={`candidate-profile-session${session ? " active" : ""}`}>
              <div className="candidate-profile-session-icon">{session ? <Play size={17} fill="currentColor" /> : <Code2 size={18} />}</div>
              <span>{session ? "ASSESSMENT IN PROGRESS" : "READY FOR YOUR NEXT STEP"}</span>
              <h2>{session ? activeChallenge?.title ?? "Continue your assessment" : "Keep building your progress"}</h2>
              <p>{session
                ? `${timeLabel} remaining · ${formatNumber(Math.max(0, session.tokenBudget - session.tokensUsed))} tokens left`
                : `${formatNumber(challengeCount)} published ${challengeCount === 1 ? "challenge is" : "challenges are"} available to you.`}</p>
              <button type="button" onClick={session ? onContinue : onBrowseChallenges}>{session ? "Continue assessment" : "Browse challenges"} <ArrowRight size={14} /></button>
            </section>

            <section className="candidate-profile-card candidate-profile-security">
              <div className="candidate-profile-section-heading"><div className="candidate-profile-section-icon green"><ShieldCheck size={17} /></div><div><h2>Assessment privacy</h2><p>Your work stays protected.</p></div></div>
              <ul><li>Code is autosaved during active sessions.</li><li>Prompts and test activity are stored with your attempt.</li><li>Only authorized evaluators can review your scorecard.</li></ul>
            </section>
          </aside>
        </div>
      </div>
    </CandidateSimplePage>
  );
}

function formatCandidateDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function CandidateSimplePage({ user, title, children, onBack, onSignOut, wide = false }: {
  user: User;
  title: string;
  children: React.ReactNode;
  onBack: () => void;
  onSignOut: () => void;
  wide?: boolean;
}) {
  return (
    <div className="candidate-simple-page">
      <header className="candidate-simple-top">
        <a className="brand" href="#" onClick={(event) => event.preventDefault()} aria-label="CODE MASTER home"><BrandIdentity /></a>
        <div><span className="top-avatar">{getInitials(user.name)}</span><strong>{user.name}</strong><button className="signout-button" onClick={onSignOut}><LogOut size={14} /> Logout</button></div>
      </header>
      <main className={`candidate-simple-content${wide ? " candidate-simple-content-wide" : ""}`}>
        <button className="back-link" onClick={onBack}><ArrowLeft size={15} /> Dashboard</button>
        <div className="eyebrow"><span className="eyebrow-dot" /> CANDIDATE PORTAL</div>
        <h1>{title}</h1>
        {children}
      </main>
    </div>
  );
}

function AuthLoading() {
  return (
    <main className="auth-loading">
      <BrandIdentity />
      <LoaderCircle className="spin" size={18} />
      <span>Checking your account…</span>
    </main>
  );
}

function AuthPage({
  mode,
  error,
  loading,
  onModeChange,
  onSubmit,
}: {
  mode: "login" | "signup";
  error: string;
  loading: boolean;
  onModeChange: (mode: "login" | "signup") => void;
  onSubmit: (values: { name?: string; email: string; password: string }) => void;
}) {
  const isSignup = mode === "signup";
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  return (
    <main className="auth-page">
      <section className="auth-story">
        <a className="brand auth-brand" href="#" onClick={(event) => event.preventDefault()}>
          <BrandIdentity />
        </a>
        <div className="auth-story-copy">
          <h1>Code is the output.<br />Thinking is the <span>signal.</span></h1>
          <p>Show how you reason, guide AI, test ideas, and debug. CODE MASTER evaluates the decisions behind a working solution—not just the final answer.</p>
          <div className="auth-process" aria-label="Assessment workflow">
            <div className="auth-process-row"><span>01</span><div><strong>Reason</strong><p>Start with your own approach.</p></div></div>
            <div className="auth-process-row"><span>02</span><div><strong>Guide</strong><p>Ask AI for a focused clue.</p></div></div>
            <div className="auth-process-row"><span>03</span><div><strong>Verify</strong><p>Test, debug, and refine.</p></div></div>
          </div>
        </div>
        <div className="auth-story-footer">REASON <span>/</span> GUIDE <span>/</span> VERIFY</div>
      </section>
      <section className="auth-form-side">
        <div className="auth-mobile-brand">
          <BrandIdentity />
        </div>
        <div className="auth-card">
          <div className="auth-card-eyebrow">{isSignup ? "YOUR NEXT CHAPTER" : "WELCOME BACK"}</div>
          <h2>{isSignup ? "Create your account" : "Sign in to CODE MASTER"}</h2>
          <p className="auth-card-copy">{isSignup ? "Set up your candidate profile to get started." : "Pick up where you left off on your assessment."}</p>

          <div className="auth-mode-switch" role="tablist" aria-label="Account action">
            <button type="button" role="tab" aria-selected={!isSignup} className={!isSignup ? "selected" : ""} onClick={() => onModeChange("login")}>Sign in</button>
            <button type="button" role="tab" aria-selected={isSignup} className={isSignup ? "selected" : ""} onClick={() => onModeChange("signup")}>Create account</button>
          </div>

          <form className="auth-form" onSubmit={(event) => {
            event.preventDefault();
            onSubmit({ name: isSignup ? name : undefined, email, password });
          }}>
            {isSignup && (
              <label className="auth-field">
                <span>Full name</span>
                <div className="auth-input-wrap"><UserRound size={16} /><input autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Alex Morgan" required minLength={2} maxLength={80} /></div>
              </label>
            )}
            <label className="auth-field">
              <span>Email address</span>
              <div className="auth-input-wrap"><Mail size={16} /><input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required maxLength={254} /></div>
            </label>
            <label className="auth-field">
              <span>Password</span>
              <div className="auth-input-wrap"><LockKeyhole size={16} /><input type={showPassword ? "text" : "password"} autoComplete={isSignup ? "new-password" : "current-password"} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={isSignup ? "At least 8 characters" : "Enter your password"} required minLength={isSignup ? 8 : undefined} maxLength={128} /><button className="password-visibility" type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? <EyeOff size={15} /> : <Eye size={15} />}</button></div>
            </label>
            {error && <div className="auth-error" role="alert"><CircleHelp size={15} />{error}</div>}
            <button className="button auth-submit" type="submit" disabled={loading}>
              {loading ? <LoaderCircle className="spin" size={16} /> : null}
              {loading ? "Please wait…" : isSignup ? "Create account" : "Sign in"}
              {!loading && <ArrowRight size={16} />}
            </button>
          </form>

          <div className="auth-privacy"><ShieldCheck size={14} /><span>Your account and assessment activity are stored securely.</span></div>
        </div>
        <div className="auth-footer"><span>CODE MASTER Assessment</span><span>Think deeply. Build intelligently.</span></div>
      </section>
    </main>
  );
}

function getInitials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("");
}

function Sidebar({ active, challengeCount, onSelect }: { active: string; challengeCount: number; onSelect: (value: string) => void }) {
  const items = [
    { label: "Dashboard", icon: BookOpen },
    { label: "My Challenges", icon: Code2 },
    { label: "Coding Workspace", icon: FileCode2 },
    { label: "My Results", icon: Gauge },
    { label: "Profile", icon: UserRound },
  ];
  return (
    <aside className="sidebar">
      <a className="brand" href="#" onClick={(event) => event.preventDefault()}>
        <BrandIdentity />
      </a>
      <div className="workspace-label">WORKSPACE</div>
      <nav className="side-nav">
        {items.map(({ label, icon: Icon }) => <button key={label} className={active === label ? "nav-link active" : "nav-link"} onClick={() => onSelect(label)}><Icon size={17} />{label}{label === "My Challenges" && <span className="nav-count">{challengeCount}</span>}</button>)}
        <button className="nav-link" onClick={() => onSelect("Logout")}><LogOut size={17} />Logout</button>
      </nav>
      <div className="sidebar-bottom">
        <div className="help-card"><div className="help-icon"><CircleHelp size={17} /></div><strong>Need a hand?</strong><span>Read the candidate guide</span><ArrowUpRight size={14} className="help-arrow" /></div>
      </div>
    </aside>
  );
}

function TopBar() {
  return (
    <header className="topbar">
      <div className="breadcrumbs"><span>Assessment</span><span className="crumb-slash">/</span><strong>Overview</strong></div>
    </header>
  );
}

function Workspace(props: {
  challenge: Challenge;
  session: Session;
  turns: Turn[];
  prompt: string;
  code: string;
  loading: boolean;
  error: string;
  timeLabel: string;
  remainingSeconds: number;
  tokenPercent: number;
  tokensRemaining: number;
  activeTab: "assistant" | "history";
  setActiveTab: (tab: "assistant" | "history") => void;
  setPrompt: (value: string) => void;
  setCode: (value: string) => void;
  sendPrompt: () => void;
  onSubmit: () => void;
  testRun: TestRunResult | null;
  canSubmit: boolean;
  runningTests: boolean;
  onRunTests: () => void;
  onBack: () => void;
  onSignOut: () => void;
}) {
  const {
    challenge, turns, prompt, code, loading, error, timeLabel, remainingSeconds, tokenPercent,
    tokensRemaining, activeTab, setActiveTab, setPrompt, setCode, sendPrompt, onBack, onSignOut, onSubmit,
    testRun, runningTests, onRunTests,
    canSubmit,
  } = props;
  const editorLanguages = [
    { value: "javascript", label: "JavaScript", extension: "js" },
    { value: "c", label: "C", extension: "c" },
    { value: "cpp", label: "C++", extension: "cpp" },
    { value: "python", label: "Python", extension: "py" },
    { value: "java", label: "Java", extension: "java" },
  ];
  const [selectedLanguage, setSelectedLanguage] = useState(() => {
    const challengeLanguage = (challenge.languages ?? [challenge.language])
      .find((language) => editorLanguages.some((option) => option.value === language.toLowerCase()));
    return challengeLanguage?.toLowerCase() ?? "javascript";
  });
  const selectedLanguageOption = editorLanguages.find((language) => language.value === selectedLanguage) ?? editorLanguages[0];
  const javascriptRunnerSelected = selectedLanguage === "javascript";
  const warning = tokenPercent >= 80;
  const timeWarning = remainingSeconds <= 5 * 60;
  const debugPhase = Boolean(props.session.bugInjected) || testRun?.phase === "debug";
  const workspaceErrorContext = getWorkspaceErrorContext(testRun, error);

  return (
    <div className="workspace-shell">
      <header className="workspace-topbar">
        <a className="brand" href="#" onClick={(event) => event.preventDefault()} aria-label="CODE MASTER home"><BrandIdentity /></a>
        <div className="workspace-title"><span>ASSESSMENT WORKSPACE</span><strong>{challenge.title}</strong></div>
        <div className={`workspace-phase${debugPhase ? " debug" : ""}`}><span />{debugPhase ? "DEBUG & RESUBMIT" : "INITIAL SOLUTION"}</div>
        <div className="workspace-top-actions">
          <div className={`timer-chip${timeWarning ? " urgent" : ""}`} role="timer" aria-label={`${timeLabel} remaining`}><Clock3 size={15} /><span>{timeLabel}</span><small>remaining</small></div>
          <button className="signout-button" onClick={onSignOut}><LogOut size={14} /> Sign out</button>
          <button className="button button-submit" onClick={onSubmit} disabled={loading || !canSubmit || !javascriptRunnerSelected} title={!javascriptRunnerSelected ? "The assessment runner currently supports JavaScript only" : canSubmit ? "Submit the code that passed debug tests" : "Pass debug tests with the current code before submitting"}><ArrowRight size={15} /> Submit solution</button>
        </div>
      </header>
      <div className="workspace-body">
        <aside className="challenge-panel">
          <button className="back-link" onClick={onBack}><ArrowLeft size={15} /> Back to overview</button>
          <div className="challenge-kicker">CHALLENGE BRIEF <span>·</span> {selectedLanguageOption.label.toUpperCase()}</div>
          <h1>{challenge.title}</h1>
          <div className="challenge-panel-summary"><span><Clock3 size={14} />{challenge.timeLimitMinutes} min</span><span><Gauge size={14} />{formatNumber(challenge.tokenBudget)} tokens</span></div>
          <div className="panel-section"><h3><BookOpen size={16} /> Problem</h3><p>{challenge.statement}</p>{challenge.id === "sum-even-numbers" && <p>Return the sum of all even numbers in the input array. If the array is empty, return <code>0</code>.</p>}</div>
          {challenge.id === "sum-even-numbers" && <><div className="panel-section"><h3><Check size={16} /> Requirements</h3><ul><li>Only include even integers in the sum.</li><li>Return <code>0</code> for an empty array.</li><li>Do not mutate the input array.</li></ul></div>
            <div className="example-box"><div className="example-head">EXAMPLE <span>01</span></div><code>sumEvenNumbers([1, 2, 3, 4])</code><div className="example-output"><ArrowRight size={14} /> <code>6</code></div></div></>}
          <div className="challenge-panel-foot"><ShieldCheck size={15} /><span>Your work is autosaved to this session.</span></div>
        </aside>

        <main className="editor-area">
          <div className={`workspace-phase-banner${debugPhase ? " debug" : ""}`}>
            <div className="workspace-phase-icon">{debugPhase ? <Lightbulb size={17} /> : <Code2 size={17} />}</div>
            <div><strong>{debugPhase ? "Debug the injected bug" : "Build your solution"}</strong><span>{debugPhase ? "Use the failing cases to guide your fix, then rerun the tests." : "Use the requirements, ask for focused hints, and validate your code."}</span></div>
            <span className="workspace-phase-step">{debugPhase ? "STEP 2 OF 2" : "STEP 1 OF 2"}</span>
          </div>
          <div className="editor-toolbar"><div className="file-tab"><FileCode2 size={15} /><span>solution.{selectedLanguageOption.extension}</span><span className="unsaved-dot" /></div><div className="editor-toolbar-right"><label className="language-chip" htmlFor="workspace-language">Language<select id="workspace-language" value={selectedLanguage} onChange={(event) => setSelectedLanguage(event.target.value)} aria-label="Select editor language">{editorLanguages.map((language) => <option key={language.value} value={language.value}>{language.label}</option>)}</select></label><button className="toolbar-icon" title="Format code"><ArrowDown size={15} /></button></div></div>
          <div className="editor-wrap">
            <div className="line-numbers">{code.split("\n").map((_, index) => <span key={index}>{String(index + 1).padStart(2, "0")}</span>)}</div>
            <textarea className="code-editor" aria-label="Code editor" spellCheck={false} value={code} onChange={(event) => setCode(event.target.value)} />
          </div>
          <div className="editor-bottom"><span><span className="editor-status-dot" /> {selectedLanguageOption.label}</span><span>UTF-8 <span className="separator">·</span> LF</span></div>
          <div className="execution-bar"><div><div className="execution-icon"><Play size={14} fill="currentColor" /></div><div><strong>Run your solution</strong><span>{!javascriptRunnerSelected ? "Testing is available for JavaScript only" : testRun ? `${testRun.phase === "initial" ? "Initial" : "Debug"} tests · ${testRun.testScore} rubric points` : "Runs public and hidden tests in a restricted process"}</span></div></div><button className="button button-run" onClick={onRunTests} disabled={loading || runningTests || !javascriptRunnerSelected} title={!javascriptRunnerSelected ? "The assessment runner currently supports JavaScript only" : undefined}><Play size={14} fill="currentColor" /> {runningTests ? "Running…" : "Run tests"}</button></div>
          <div className="runner-note"><ShieldCheck size={15} /> {javascriptRunnerSelected ? "Code runs in a separate Node process with the permission model, a memory cap, and execution timeouts." : "This changes the editor language and filename only. Test execution and submission currently support JavaScript only."}</div>
          {testRun && <section className={`test-results-card ${testRun.passed ? "tests-passed" : "tests-failed"}`} aria-live="polite">
            <div className="test-results-heading"><div><strong>{testRun.phase === "initial" ? "Initial evaluation" : "Debug evaluation"}</strong><span>{testRun.message}</span></div><span className={`test-run-badge ${testRun.passed ? "passed" : "failed"}`}>{testRun.passed ? "PASSED" : "NEEDS WORK"}</span></div>
            <div className="test-results-list">{testRun.results.map((result) => <div className="test-result-row" key={result.id}><span className={result.passed ? "test-result-icon pass" : "test-result-icon fail"}>{result.passed ? <Check size={12} /> : <X size={12} />}</span><strong>{result.name}</strong><span>{result.passed ? "Passed" : result.error ?? `Expected ${JSON.stringify(result.expected)}, received ${JSON.stringify(result.actual)}`}</span></div>)}</div>
            {testRun.hiddenSummary.total > 0 && <div className="hidden-test-summary"><ShieldCheck size={13} /> Hidden tests: {testRun.hiddenSummary.passed}/{testRun.hiddenSummary.total} passed. Inputs and expected values stay private.</div>}
            {testRun.phase === "initial" && testRun.bugInjected && <div className="bug-notice"><Lightbulb size={14} /><span><strong>Debugging phase started.</strong> {testRun.bugDescription ?? "A reproducible bug was injected. Use the test feedback to find and fix it."}</span></div>}
            {testRun.warning && <div className="inline-error"><X size={14} />{testRun.warning}</div>}
          </section>}
        </main>

        <aside className="assistant-panel">
          <div className="assistant-heading"><div className="assistant-heading-icon"><Sparkles size={17} /></div><div><strong>AI assistant</strong><span><i /> Hint mode</span></div><button className="more-button" aria-label="More options">···</button></div>
          <div className="assistant-tabs"><button className={activeTab === "assistant" ? "assistant-tab selected" : "assistant-tab"} onClick={() => setActiveTab("assistant")}><MessageSquareText size={15} /> Assistant</button><button className={activeTab === "history" ? "assistant-tab selected" : "assistant-tab"} onClick={() => setActiveTab("history")}><Clock3 size={15} /> History{turns.length > 0 && <span className="tab-count">{turns.length}</span>}</button></div>
          <div className="chat-content">
            {activeTab === "assistant" ? (
              <>
                <div className="assistant-welcome"><div className="welcome-sparkle"><Sparkles size={18} /></div><strong>Let’s solve this together.</strong><p>Ask a focused question for a clue. The assistant guides your thinking without writing the solution for you.</p></div>
                {turns.map((turn) => <div className="chat-turn" key={turn.id}><div className="user-bubble">{turn.prompt}</div><div className="assistant-reply"><div className="reply-avatar"><Sparkles size={13} /></div><div><strong>CODE MASTER assistant</strong><p>{turn.response}</p><small>{formatNumber(turn.tokensUsed)} tokens · concise context</small></div></div></div>)}
                <div className="suggestion-label">TRY ASKING</div>
                <button className="suggestion-chip" onClick={() => setPrompt("What edge cases should I consider?")}>What edge cases should I consider? <ArrowUpRight size={13} /></button>
                <button className="suggestion-chip" onClick={() => setPrompt("Help me reason through the approach before coding.")}>Help me reason through the approach <ArrowUpRight size={13} /></button>
              </>
            ) : (
              <div className="history-list">
                {turns.length === 0 ? <div className="empty-history"><Clock3 size={20} /><strong>No prompts yet</strong><span>Your conversation will appear here.</span></div> : turns.map((turn, index) => <button key={turn.id} className="history-item" onClick={() => setPrompt(turn.prompt)}><span className="history-number">0{index + 1}</span><span>{turn.prompt}</span><ArrowRight size={14} /></button>)}
              </div>
            )}
          </div>
          {error && <div className="inline-error"><X size={14} />{error}</div>}
          <form className="prompt-box" onSubmit={(event) => { event.preventDefault(); sendPrompt(); }}>
            <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Ask a clear, focused question…" rows={3} />
            {workspaceErrorContext && <div className="prompt-context-note"><Lightbulb size={12} /> Latest workspace error will be included with your prompt.</div>}
            <div className="prompt-actions"><span><Plus size={15} /> Add context</span><button type="submit" disabled={!prompt.trim() || loading} aria-label="Send prompt">{loading ? <LoaderCircle className="spin" size={16} /> : <Send size={15} />}</button></div>
          </form>
          <div className={warning ? "token-card token-warning" : "token-card"}>
            <div className="token-card-head"><span><Gauge size={15} /> TOKEN BUDGET</span><strong>{formatNumber(tokensRemaining)} <small>left</small></strong></div>
            <div className="token-track"><span style={{ width: `${tokenPercent}%` }} /></div>
            <div className="token-meta"><span>{formatNumber(props.session.tokensUsed)} used</span><span>{tokenPercent}%</span><span>{formatNumber(props.session.tokenBudget)} total</span></div>
            {warning ? <div className="token-tip warning-tip"><Lightbulb size={13} /> Budget is running low. Share only the failing case and relevant code.</div> : <div className="token-tip"><Lightbulb size={13} /> Focused prompts save tokens. Recent context is summarized automatically.</div>}
          </div>
          <div className="assistant-disclaimer"><ShieldCheck size={13} /> Hints only; your prompts and replies are part of the assessment record.</div>
        </aside>
      </div>
    </div>
  );
}

export default App;
