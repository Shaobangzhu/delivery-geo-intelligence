import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { artifactRoot, batches, root } from "./results.mjs";
import { evidenceDiagnostic, localInputs, summarizeEvidence, verifyBatch } from "./audit.mjs";

const ciArtifacts = {
  "allure-Backend unit tests": [["backend", "unit"]],
  "allure-Frontend unit tests": [["frontend", "unit"]],
  "allure-integration": [["backend", "integration"]],
  "allure-coverage": [["backend", "all"], ["frontend", "coverage"]],
  "allure-e2e": [["e2e", "chromium"]]
};

function expectDirectories(path, names) {
  const entries = readdirSync(path, { withFileTypes: true });
  if (entries.length !== names.length || entries.some((entry) => !entry.isDirectory() || !names.includes(entry.name))) {
    throw new Error("evidence_artifact_layout_mismatch");
  }
}

function summarize(inputs, options) {
  const summary = summarizeEvidence(inputs, options);
  writeFileSync(join(artifactRoot, "allure-summary.json"), JSON.stringify(summary, null, 2));
  console.log(`Audited Allure evidence: ${summary.results} test executions; partial=${summary.partial}`);
}

function verifyCi() {
  const { GITHUB_SHA: commit, GITHUB_RUN_ID: ciRun } = process.env;
  if (!/^[a-f0-9]{40}$/.test(commit ?? "") || !/^\d+$/.test(ciRun ?? "")) throw new Error("evidence_ci_source_missing");
  const downloads = join(artifactRoot, "ci-input");
  expectDirectories(downloads, Object.keys(ciArtifacts));
  const inputs = Object.entries(ciArtifacts).flatMap(([artifact, scopes]) => {
    const path = join(downloads, artifact);
    expectDirectories(path, scopes.map(([layer]) => layer));
    return scopes.map(([layer, execution]) => {
      expectDirectories(join(path, layer), [execution]);
      return { directory: join(path, layer, execution), layer, execution };
    });
  });
  summarize(inputs, { requirePassed: true, source: { commit, ciRun, environment: "github-actions", runtime: process.version } });
  for (const { directory, layer, execution } of inputs) {
    const destination = join(artifactRoot, "allure-results", layer, execution);
    mkdirSync(join(artifactRoot, "allure-results", layer), { recursive: true });
    cpSync(directory, destination, { recursive: true, force: false, errorOnExist: true });
  }
}

function clean() {
  for (const name of [".allure-raw", "allure-results", "allure-summary.json", "allure-verification.json"]) {
    rmSync(join(artifactRoot, name), { recursive: true, force: true });
  }
}

async function runTests() {
  clean();
  let originalExit = 0;
  for (const args of [["run", "test", "-w", "backend"], ["run", "test", "-w", "frontend"], ["run", "test:e2e"]]) {
    const code = await new Promise((resolve, reject) => {
      const child = spawn(process.platform === "win32" ? "npm.cmd" : "npm", args, { cwd: root, stdio: "inherit" });
      child.once("error", reject);
      child.once("exit", (status) => resolve(status ?? 1));
    });
    originalExit ||= code;
  }
  process.exitCode = originalExit;
  const inputs = localInputs(artifactRoot, { backend: ["all"], frontend: ["unit"], e2e: ["chromium"] });
  if (originalExit === 0 && inputs.length !== 3) throw new Error("evidence_batch_missing");
  summarize(inputs, { requirePassed: originalExit === 0 });
}

try {
  const [command, ...files] = process.argv.slice(2);
  if (command === "ci") verifyCi();
  else if (command === "clean") clean();
  else if (command === "test") await runTests();
  else if (command === "junit" && files.length === 3) {
    const [layer, execution, file] = files;
    if (!Object.hasOwn(batches, layer) || !batches[layer].includes(execution)) throw new Error("evidence_unknown_scope");
    const { verifyJUnit } = await import("./junit.mjs");
    const directory = join(artifactRoot, "allure-results", layer, execution);
    const { manifest: { counts }, identities, caseNames } = verifyBatch(directory, layer, execution, { requirePassed: true });
    const junit = verifyJUnit(file, true, layer === "backend" ? caseNames : undefined);
    if (junit.total !== identities.length || junit.skipped !== (counts.skipped ?? 0)) throw new Error("evidence_junit_counts_mismatch");
    console.log("Required JUnit evidence verified against the audited batch");
  } else throw new Error("evidence_unknown_command");
} catch (error) {
  console.error(evidenceDiagnostic(error));
  if (!process.exitCode) process.exitCode = 1;
}
