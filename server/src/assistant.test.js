import assert from "node:assert/strict";
import { test } from "node:test";
import { createAssessmentHint } from "./assistant.js";

test("responds to a request for the answer with a clue, not a solution", () => {
  const hint = createAssessmentHint({
    prompt: "Give me the code for this",
    bugInjected: false,
    hasCode: false,
  });
  assert.match(hint, /smallest input|tiny input|example|rule/i);
  assert.ok(hint.length < 180);
  assert.doesNotMatch(hint, /```|function\s+\w+\s*\(/i);
});

test("tailors debugging guidance to the active debugging phase", () => {
  const hint = createAssessmentHint({
    prompt: "Why is this failing?",
    bugInjected: true,
    hasCode: true,
  });
  assert.match(hint, /injected change|changed line|changed branch/i);
  assert.match(hint, /failing public input|failing case/i);
});

test("gives a separate hint for test-case and prompt-efficiency questions", () => {
  const casesHint = createAssessmentHint({
    prompt: "What edge cases should I test?",
    bugInjected: false,
    hasCode: true,
  });
  const promptHint = createAssessmentHint({
    prompt: "How do I ask AI efficiently?",
    bugInjected: false,
    hasCode: true,
  });
  assert.match(casesHint, /minimal valid input|boundary|constraints/i);
  assert.match(promptHint, /failing public case|latest change|token-light prompt/i);
  assert.notEqual(casesHint, promptHint);
});

test("varies repeated intent responses using recent assistant replies", () => {
  const prompt = "How do I debug this issue?";
  const first = createAssessmentHint({ prompt, bugInjected: false, hasCode: true });
  const second = createAssessmentHint({ prompt, bugInjected: false, hasCode: true, recentResponses: [first] });
  assert.notEqual(second, first);
  assert.ok(second.length < 180);
});

test("uses workspace execution errors to give a specific debugging clue", () => {
  const timeoutHint = createAssessmentHint({
    prompt: "Why did my test fail?",
    bugInjected: false,
    hasCode: true,
    workspaceError: "Execution timed out.",
  });
  const mismatchHint = createAssessmentHint({
    prompt: "Why did my test fail?",
    bugInjected: false,
    hasCode: true,
    workspaceError: "Public case: expected 6, received 4.",
  });
  assert.match(timeoutHint, /timed out|timeout|loop/i);
  assert.match(mismatchHint, /value mismatch|expected result|output differs/i);
  assert.notEqual(timeoutHint, mismatchHint);
});
