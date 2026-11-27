import vm from "node:vm";

const maximumCodeLength = 100000;
const maximumTests = 50;
const executionTimeoutMs = 180;

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function execute(payload) {
  if (!payload || typeof payload.code !== "string" || payload.code.length > maximumCodeLength) {
    throw new Error("Code is missing or exceeds the runner limit.");
  }
  if (!Array.isArray(payload.tests) || payload.tests.length > maximumTests) {
    throw new Error("Test case count exceeds the runner limit.");
  }

  const source = `${payload.code}\n;globalThis.__assessmentExports = { ...globalThis };`;
  const results = [];
  let compileError = null;
  for (const test of payload.tests) {
    let passed = false;
    let actual;
    let error = null;
    try {
      const context = vm.createContext(Object.create(null), {
        codeGeneration: { strings: false, wasm: false },
      });
      new vm.Script(source, { filename: "candidate-submission.js" }).runInContext(context, {
        timeout: executionTimeoutMs,
        breakOnSigint: true,
      });
      const exported = context.__assessmentExports ?? {};
      const names = Object.keys(exported).filter((name) =>
        name !== "__assessmentExports" && typeof exported[name] === "function",
      );
      const requestedName = typeof payload.functionName === "string" &&
        /^[A-Za-z_$][\w$]*$/.test(payload.functionName) ? payload.functionName : null;
      const functionName = requestedName
        ? requestedName
        : names.length === 1 ? names[0] : null;
      if (!functionName) throw new Error("Define one function, or use the challenge's required function name.");
      const inputLiteral = JSON.stringify(test.input);
      if (inputLiteral === undefined) throw new Error("Test input must be JSON serializable.");
      const functionExpression = requestedName
        ? requestedName
        : `globalThis.__assessmentExports[${JSON.stringify(functionName)}]`;
      const invocation = new vm.Script(
        `globalThis.__result = ${functionExpression}(${inputLiteral});`,
        { filename: "assessment-invocation.js" },
      );
      invocation.runInContext(context, { timeout: executionTimeoutMs });
      actual = context.__result;
      const actualJson = stableJson(actual);
      const expectedJson = stableJson(test.expected);
      passed = actualJson === expectedJson;
      if (!passed) error = "Output did not match expected value.";
    } catch (caught) {
      const message = caught && typeof caught.message === "string"
        ? caught.message
        : typeof caught === "string" ? caught : "Execution failed.";
      error = message.toLowerCase().includes("timed out") ? "Execution timed out." : message.slice(0, 240);
      if (message.includes("SyntaxError")) compileError = error;
    }
    results.push({ passed, actual, error });
  }
  return { results, compileError };
}

let input = "";
for await (const chunk of process.stdin) {
  input += chunk;
  if (input.length > 1024 * 1024) {
    process.stdout.write(JSON.stringify({ error: "Runner input limit exceeded." }));
    process.exitCode = 1;
    break;
  }
}

try {
  process.stdout.write(JSON.stringify(execute(JSON.parse(input))));
} catch (error) {
  process.stdout.write(JSON.stringify({ error: error instanceof Error ? error.message : "Runner failed." }));
  process.exitCode = 1;
}
