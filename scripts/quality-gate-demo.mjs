import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { verifyBatch } from "./allure/audit.mjs";
import { verifyJUnit } from "./allure/junit.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const npm = process.env.npm_execpath;
assert.ok(npm && existsSync(npm), "Run through npm run quality:demo");
const entries = [".github/workflows/ci.yml", "backend/src", "backend/test", "backend/evals", "backend/package.json",
  "backend/tsconfig.json", "backend/tsconfig.evals.json", "frontend/package.json", "scripts", "package.json", "package-lock.json"];
const skip = new Set(["node_modules", "dist", "dist-e2e", "coverage", "reports", "artifacts", ".git",
  "data", "mongodb-data", "dump", "dumps", "backup", "backups", "private-exports"]);
const filter = (path) => !skip.has(basename(path)) && !basename(path).startsWith(".env") && !/ \d+\.[^.]+$/.test(basename(path));
const command = "npm run test:backend:unit";
const expectedFailures = [
  "Mongo transient connectivity errors, recovery, and failing sinks remain isolated",
  "unavailable database status is an explicit observation in a valid status contract"
];

const outputRoot = join(root, "reports/quality-gate-demo");
mkdirSync(outputRoot, { recursive: true });
const destination = mkdtempSync(join(outputRoot, "run-"));
const sandbox = mkdtempSync(join(tmpdir(), "dgi-quality-demo-"));
const env = { PATH: process.env.PATH, HOME: sandbox, TMPDIR: sandbox, TZ: "UTC", NODE_ENV: "test" };
const targetPath = "backend/src/observability/routes.ts";
const target = join(sandbox, targetPath);
const results = [];
let baseline;

try {
  for (const entry of entries) cpSync(join(root, entry), join(sandbox, entry), { recursive: true, filter });
  for (const entry of ["node_modules", "backend/node_modules"]) {
    if (existsSync(join(root, entry))) symlinkSync(join(root, entry), join(sandbox, entry), "dir");
  }
  const original = readFileSync(target, "utf8");
  const needle = 'evidence: errorCategory ? "failure" : "success"';
  assert.equal(original.split(needle).length, 2, "Expected one guarded health evidence assignment");
  for (const [phase, expectedExit] of [["baseline", 0], ["regression", 1], ["restored", 0]]) {
    writeFileSync(target, phase === "regression" ? original.replace(needle, 'evidence: "success"') : original);
    const started = performance.now();
    const test = spawnSync(process.execPath, [npm, "run", "test:backend:unit"], {
      cwd: sandbox, env, encoding: "utf8", timeout: 180_000, maxBuffer: 20_000_000
    });
    const durationSeconds = Math.round((performance.now() - started) / 10) / 100;
    const output = join(destination, phase);
    mkdirSync(output);
    writeFileSync(join(output, "execution-local-only.log"), `${test.stdout ?? ""}\n${test.stderr ?? ""}`);
    assert.ok(!test.error && !test.signal, "Demo subprocess did not finish normally");
    assert.equal(test.status, expectedExit, `Unexpected ${phase} quality check exit; inspect the isolated demo`);

    const batch = join(sandbox, "artifacts/allure-results/backend/unit");
    const { manifest, identities } = verifyBatch(batch, "backend", "unit", { requirePassed: expectedExit === 0 });
    assert.equal(manifest.testExitCode, test.status);
    const cases = identities.map((id) => JSON.parse(readFileSync(join(batch, `${id}-result.json`))));
    const failed = cases.filter(({ status }) => status === "failed" || status === "broken").map(({ name }) => name).sort();
    assert.deepEqual(failed, expectedExit === 0 ? [] : expectedFailures);
    const selection = cases.map(({ historyId }) => historyId).sort();
    baseline ??= selection;
    assert.deepEqual(selection, baseline, "The three phases must execute the same audited cases");

    const junit = join(sandbox, "reports/backend-unit.xml");
    assert.deepEqual(verifyJUnit(junit, expectedExit === 0),
      { total: cases.length, failures: failed.length, skipped: manifest.counts.skipped ?? 0 },
      "JUnit must agree with audited outcomes");
    cpSync(batch, join(output, "results"), { recursive: true });
    cpSync(junit, join(output, "junit-local-only.xml"));
    results.push({ phase, command, exitCode: test.status, durationSeconds, counts: manifest.counts, failed });
    console.log(`quality_demo ${phase}: exit=${test.status} counts=${JSON.stringify(manifest.counts)} duration=${durationSeconds}s`);
  }
  assert.equal(readFileSync(target, "utf8"), readFileSync(join(root, targetPath), "utf8"));
  writeFileSync(join(destination, "summary.json"), JSON.stringify({ runtime: process.version, dataset: "synthetic-only-v1",
    environment: "disposable-local-copy", sourceUnchanged: true, results }, null, 2));
  console.log(`Quality gate demo passed: ${destination}/summary.json`);
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
