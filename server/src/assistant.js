function hashText(value) {
  let hash = 0;
  for (const character of value) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return hash;
}

function chooseHint(prompt, options, recentResponses) {
  const start = hashText(prompt.toLowerCase()) % options.length;
  const previous = new Set(recentResponses.map((response) => response.trim().toLowerCase()));
  for (let offset = 0; offset < options.length; offset += 1) {
    const option = options[(start + offset) % options.length];
    if (!previous.has(option.toLowerCase())) return option;
  }
  return options[(start + recentResponses.length) % options.length];
}

export function createAssessmentHint({ prompt, bugInjected, hasCode, workspaceError = "", recentResponses = [] }) {
  const question = prompt.toLowerCase();
  let options;

  if (/\b(full|complete|entire|direct)\s+(solution|answer|code)\b|\b(give|show|write|provide|generate)\s+(me\s+)?(the\s+)?(code|solution|answer)\b|\bjust (tell|give) me\b/.test(question)) {
    options = [
      "I’ll give a clue, not finished code: identify the decision your function makes, then test it on the smallest input.",
      "Turn the prompt into one tiny input/output example first. What rule must your implementation follow?",
      "Before coding, state what the input means and what must be returned. Which example can check that rule?",
    ];
  } else if (/\b(error|exception|fail(?:ed|ing|s)?|wrong|bug|debug|not working|doesn't work)\b/.test(question)) {
    const error = workspaceError.toLowerCase();
    options = /timed out|timeout/.test(error)
      ? [
          "The workspace timed out. Look for an unbounded loop or repeated work; try the smallest input to isolate it.",
          "A timeout points to work that isn't finishing. Which loop or recursive step must make progress?",
          "Reduce the input and inspect every loop's exit condition. What stops the repeated work?",
        ]
      : /syntaxerror|unexpected token|parse error/.test(error)
        ? [
            "The workspace reports a syntax issue. Check the named token and nearby delimiters before changing the logic.",
            "Start at the token named in the error, then inspect the expression immediately before it.",
            "A parse error happens before the tests run; verify the surrounding brackets and separators first.",
          ]
        : /did not match expected|expected .*received/.test(error)
          ? [
              "The public test reports a value mismatch. Trace its input through each decision and compare expected with received.",
              "Use the reported input to find the first step where your value differs from the expected result.",
              "The code ran, but its output differs. Which condition first changes the result for that public input?",
            ]
          : workspaceError
            ? [
                "Use the workspace message as a pointer: isolate the first failing step, change one thing, and retry.",
                "Start with the reported workspace issue and verify one assumption at a time.",
                "Focus on the earliest failing step in the workspace, not the whole solution at once.",
              ]
            : bugInjected
      ? [
          "Compare the injected change with the requirement. Which condition or value changed, and what does one failing input reveal?",
          "Trace one failing public input through the changed line. Where does it first diverge from the expected behavior?",
          "Inspect the changed branch with one failing case; predict its result, then rerun after one small edit.",
        ]
      : hasCode
        ? [
            "Start with the first failing public case. Trace its relevant value until it differs from what the requirement implies.",
            "Check the earliest decision your code makes for that input. Does it take the branch the problem describes?",
            "Reduce the failure to one input and one assumption; verify that assumption before editing more code.",
          ]
        : [
            "Run one public test first; its expected-versus-actual difference will help narrow down the issue.",
            "Try the smallest failing input and trace what your current approach would do at each step.",
            "Before changing anything, identify the first public case that disagrees with the requirement.",
          ];
  } else if (/\b(edge cases?|test cases?|boundary|corner cases?|what should i test)\b/.test(question)) {
    options = [
      "Test one minimal valid input, then one where the rule applies zero times. What should each produce?",
      "Choose a boundary allowed by the statement and predict its result before running it. What could expose an off-by-one?",
      "Build cases from the constraints: smallest input, repeated values, and no qualifying values. Which behavior is least certain?",
    ];
  } else if (/\b(complexity|efficient|performance|optimi[sz]e|faster|slow)\b/.test(question)) {
    options = [
      "Count full passes over n inputs before optimizing. Which operation dominates as n grows?",
      "Estimate work and extra memory separately. Can a repeated scan become one pass without obscuring correctness?",
      "Find the operation repeated most often; does its work grow linearly or compound?",
    ];
  } else if (/\b(prompt|tokens?|ask(?: the)? ai|how (?:should|do) i ask)\b/.test(question)) {
    options = [
      "Ask about one failing public case: expected vs actual, plus the relevant function. Skip unchanged challenge text and code.",
      "Send the latest change, the exact public failure, and one question about it; avoid re-pasting unchanged context.",
      "For a token-light prompt, state the symptom, expected behavior, and what you tried in one message.",
    ];
  } else if (/\b(explain|understand|what does|how does|confused)\b/.test(question)) {
    options = [
      "Trace one tiny input through each operation. What value does each step receive and return?",
      "Write down the value before and after the part you're unsure about. Which transformation changes it?",
      "Pick one line and predict its effect on a small input before checking the next line.",
    ];
  } else if (/\b(return|loop|iteration|condition|filter|variable|recursion)\b/.test(question)) {
    options = [
      "Check the part you mentioned with one included and one excluded example. What should differ between them?",
      "Trace a single input through that operation. What must be true before it runs and after it finishes?",
      "Test that step in isolation with a tiny example; what result would confirm your assumption?",
    ];
  } else {
    options = [
      "Which part of your question is uncertain? Turn it into one small prediction, then check it against your code.",
      "Try a tiny example by hand first. Which assumption in your current approach can you verify next?",
      "Focus on the first step that depends on an assumption; test only that step.",
    ];
  }

  return chooseHint(prompt, options, recentResponses.slice(-5));
}
