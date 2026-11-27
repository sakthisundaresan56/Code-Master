import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const runnerPath = join(dirname(fileURLToPath(import.meta.url)), "code-runner.js");

function run(code, input, expected) {
  const child = spawnSync(process.execPath, [
    "--permission",
    "--disable-proto=throw",
    "--max-old-space-size=64",
    runnerPath,
  ], {
    input: JSON.stringify({
      code,
      functionName: "sumEvenNumbers",
      tests: [{ input, expected }],
    }),
    encoding: "utf8",
    timeout: 5000,
  });
  if (child.error) throw child.error;
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout).results[0];
}

test("passes an array as one argument to a function declaration", () => {
  const result = run(
    "function sumEvenNumbers(numbers) { return numbers.filter((number) => number % 2 === 0).reduce((sum, number) => sum + number, 0); }",
    [1, 2, 3, 4],
    6,
  );
  assert.equal(result.passed, true);
});

test("invokes configured top-level const functions and reports mismatched output", () => {
  const result = run("const sumEvenNumbers = (numbers) => numbers.length;", [1, 2, 3], 2);
  assert.equal(result.passed, false);
  assert.equal(result.actual, 3);
  assert.match(result.error, /did not match/);
});

test("bounds infinite candidate code with the VM timeout", () => {
  const result = run("function sumEvenNumbers() { while (true) {} }", [], 0);
  assert.equal(result.passed, false);
  assert.equal(result.error, "Execution timed out.");
});
