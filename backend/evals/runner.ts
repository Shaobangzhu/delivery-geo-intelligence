import { cases } from "./cases.js";
import type { AiDiagnostics } from "../src/ai/types.js";

// Offline evaluation must fail if a fixture accidentally attempts a network request.
let networkAttempts = 0;
globalThis.fetch = async () => {
  networkAttempts++;
  throw new Error("Live requests are forbidden in offline AI evaluation");
};

const categories = new Map<string, { passed: number; total: number }>();
const diagnostics: AiDiagnostics[] = [];
let passed = 0;
console.log("DGI AI EVALUATION — synthetic fixtures / scripted mock provider");
for (const scenario of cases) {
  const category = categories.get(scenario.category) ?? { passed: 0, total: 0 };
  category.total++;
  const attemptsBefore = networkAttempts;
  try {
    await scenario.run({ observe: (value) => diagnostics.push(value) });
    if (networkAttempts !== attemptsBefore) throw new Error("Fixture attempted a network request");
    passed++; category.passed++; console.log(`PASS ${scenario.id}`);
  } catch (error) {
    console.error(`FAIL ${scenario.id}: ${error instanceof Error ? error.message : "assertion failed"}`);
  }
  categories.set(scenario.category, category);
}
for (const [name, result] of categories) console.log(`${name}: ${result.passed === result.total ? "PASS" : "FAIL"} (${result.passed}/${result.total})`);
console.log(`Total: ${passed}/${cases.length} passed; Provider calls: 0 real calls`);
console.log(`Mock benchmark (${diagnostics.length} requests, including failure probes; NOT billing):`);
for (const field of ["providerCallCount", "toolCallCount", "inputTokens", "outputTokens", "toolPayloadBytes", "latencyMs", "providerErrorCount"] as const) {
  const values = diagnostics.map((row) => row[field]);
  console.log(`  ${field}: min=${Math.min(...values)}, max=${Math.max(...values)}, total=${values.reduce((sum, value) => sum + value, 0)}`);
}
console.log("Selections are scripted. Live-model reasoning requires separate human evaluation.");
process.exitCode = passed === cases.length ? 0 : 1;
