import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import AdmZip from "adm-zip";
import test from "./support/scoped-test.mjs";
import { prepareResults, collectBatch, batches } from "../../scripts/allure/results.mjs";
import { localInputs, summarizeEvidence, verifyBatch } from "../../scripts/allure/audit.mjs";

function fixture(t, layer = "backend", execution = "unit") {
  const base = mkdtempSync(join(tmpdir(), "dgi-allure-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const raw = prepareResults(layer, execution, base), output = join(base, "allure-results", layer, execution);
  const add = (value = {}) => writeFileSync(join(raw, `${value.uuid ?? "case"}-result.json`), JSON.stringify({
    uuid: "case", name: "Synthetic operation", status: "passed", start: 10, stop: 35,
    labels: [{ name: "suite", value: "Quality infrastructure" }], ...value
  }));
  return { base, raw, output, add, collect: (code = 0) => collectBatch(layer, execution, code, base),
    results: () => readdirSync(output).filter((n) => n.endsWith("-result.json")).map((n) => JSON.parse(readFileSync(join(output, n)))) };
}

test("Allure preserves real statuses, hierarchy, duration and failed test exit metadata", (t) => {
  const f = fixture(t);
  for (const status of ["passed", "failed", "broken", "skipped", "unknown"]) f.add({ uuid: status, status });
  const manifest = f.collect(7);
  assert.deepEqual(manifest.counts, { broken: 1, failed: 1, passed: 1, skipped: 1, unknown: 1 });
  assert.equal(manifest.testExitCode, 7);
  for (const r of f.results()) {
    assert.equal(r.stop - r.start, 25);
    assert.ok(r.labels.some((l) => l.name === "suite" && l.value === "Quality infrastructure"));
    assert.ok(r.labels.some((l) => l.name === "layer" && l.value === "backend"));
  }
});

test("Allure withholds secrets, addresses, coordinates, prompts and arbitrary exception payloads", (t) => {
  const f = fixture(t);
  const secrets = ["SYNTHETIC_SECRET_token", "sk-syntheticKey12345", "Bearer synthetic-authorization",
    "123 Synthetic Street", "-122.123456, 47.654321", "synthetic prompt private contents", "synthetic completion private contents"];
  f.add({ name: `Failure ${secrets[0]}`, fullName: "https://private.invalid/record", descriptionHtml: secrets.join(" "),
    status: "failed", statusDetails: { message: `AssertionError ${secrets.join(" ")}`, trace: "at /Users/synthetic/project/backend/test/example.test.mjs:12:3" },
    parameters: [{ name: "Authorization", value: secrets[2] }], labels: [{ name: "secret", value: secrets[0] }],
    attachments: [{ name: "stdout", source: "personal.txt", type: "text/plain" }] });
  writeFileSync(join(f.raw, "personal.txt"), secrets.join(" "));
  f.collect(1);
  const text = readdirSync(f.output).map((n) => readFileSync(join(f.output, n), "utf8")).join("\n");
  for (const secret of secrets) assert.ok(!text.includes(secret));
  assert.ok(!text.includes("/Users/")); assert.ok(!text.includes("private.invalid"));
  assert.equal(f.results()[0].statusDetails.trace, "backend/test/example.test.mjs:12:3");
  assert.match(f.results()[0].statusDetails.message, /assertion_failure/);
  assert.equal(f.results()[0].attachments.length, 0);
});

test("Allure does not copy raw environment, URLs or unknown metadata fields", (t) => {
  const f = fixture(t); f.add();
  const meta = JSON.parse(readFileSync(join(f.raw, "dgi-run.json")));
  writeFileSync(join(f.raw, "dgi-run.json"), JSON.stringify({ ...meta, OPENAI_API_KEY: "SYNTHETIC_SECRET", privateUrl: "https://private.invalid" }));
  const m = f.collect();
  assert.equal(m.OPENAI_API_KEY, undefined); assert.equal(m.privateUrl, undefined);
  assert.equal(m.dataset, "synthetic-only-v1"); assert.match(m.runtime, /^v\d+\.\d+\.\d+$/);
});

test("Allure attachment audit allows only synthetic failure PNGs and inspected traces", (t) => {
  const f = fixture(t, "e2e", "chromium");
  // A real 1x1 transparent synthetic PNG; no application/customer data.
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII=", "base64");
  writeFileSync(join(f.raw, "synthetic.png"), image);
  const safe = new AdmZip(); safe.addFile("test.trace", Buffer.from('{"url":"http://127.0.0.1:4311/settings","type":"synthetic"}'));
  writeFileSync(join(f.raw, "safe.zip"), safe.toBuffer());
  const unsafe = new AdmZip(); unsafe.addFile("test.network", Buffer.from('{"name":"Authorization","value":"synthetic"}'));
  writeFileSync(join(f.raw, "unsafe.zip"), unsafe.toBuffer());
  f.add({ attachments: [{ name: "test-failed-1", source: "synthetic.png", type: "image/png" },
    { name: "trace", source: "safe.zip", type: "application/zip" }, { name: "trace", source: "unsafe.zip", type: "application/zip" },
    { name: "stdout", source: "missing.txt", type: "text/plain" }] });
  // An unrecognized attachment must not even be opened.
  writeFileSync(join(f.raw, "missing.txt"), "SYNTHETIC_SECRET");
  const m = f.collect(); assert.equal(m.auditedAttachments, 2); assert.equal(m.omittedAttachments, 2);
  assert.equal(f.results()[0].attachments.length, 2);
});

test("Allure rejects traversal, symlinks, malformed results and invalid run attestations", (t) => {
  const f = fixture(t, "e2e", "chromium");
  f.add({ attachments: [{ source: "../outside", name: "test-failed-1", type: "image/png" }] });
  assert.throws(() => f.collect(), /Unsafe Allure attachment/);
  f.add({ attachments: [{ source: "linked.png", name: "test-failed-1", type: "image/png" }] });
  writeFileSync(join(f.base, "outside"), "SYNTHETIC_SECRET"); symlinkSync(join(f.base, "outside"), join(f.raw, "linked.png"));
  assert.throws(() => f.collect(), /Unsafe Allure result file/);
  rmSync(join(f.raw, "linked.png"));
  writeFileSync(join(f.raw, "case-result.json"), "{");
  assert.throws(() => f.collect(), SyntaxError);
  writeFileSync(join(f.raw, "dgi-run.json"), "{}");
  assert.throws(() => f.collect(), /Invalid Allure run attestation/);
});

test("Allure validates layers deterministically and rejects missing or modified files", (t) => {
  const f = fixture(t); f.add(); f.collect();
  const summarize = () => summarizeEvidence(localInputs(f.base, batches));
  assert.equal(summarize().partial, true);
  for (const [layer, execution] of [["frontend", "unit"], ["e2e", "chromium"]]) {
    const raw = prepareResults(layer, execution, f.base);
    writeFileSync(join(raw, "other-result.json"), JSON.stringify({ uuid: layer, name: "Synthetic", status: "passed" }));
    collectBatch(layer, execution, 0, f.base);
  }
  const first = summarize(); const second = summarize();
  assert.deepEqual(first, second); assert.equal(first.results, 3); assert.equal(first.partial, false);
  assert.deepEqual(first.layers, ["backend", "e2e", "frontend"]);
  const file = join(f.output, readdirSync(f.output).find((n) => n.endsWith("-result.json")));
  writeFileSync(file, "{}"); assert.throws(() => summarize(), /digest_mismatch/);
  rmSync(file); assert.throws(() => summarize(), /inventory_rejected/);
});

test("Allure rejects duplicate identities and mixed commits instead of silently overwriting", (t) => {
  const f = fixture(t); f.add(); f.collect();
  const raw = prepareResults("frontend", "unit", f.base);
  writeFileSync(join(raw, "other-result.json"), JSON.stringify({ uuid: "case", name: "Duplicate", status: "passed" }));
  collectBatch("frontend", "unit", 0, f.base);
  assert.throws(() => summarizeEvidence(localInputs(f.base, batches)), /uuid_collision/);
  writeFileSync(join(raw, "other-result.json"), JSON.stringify({ uuid: "distinct", name: "Other commit", status: "passed" }));
  const meta = JSON.parse(readFileSync(join(raw, "dgi-run.json"))); meta.commit = "a".repeat(40);
  writeFileSync(join(raw, "dgi-run.json"), JSON.stringify(meta)); collectBatch("frontend", "unit", 0, f.base);
  assert.throws(() => summarizeEvidence(localInputs(f.base, batches)), /mixed_sources/);
});

test("Evidence verification rejects inconsistent manifests and unsafe resealed results", (t) => {
  const f = fixture(t); f.add({ status: "failed" }); f.collect(1);
  const manifestPath = join(f.output, "dgi-manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath));
  const verify = (options) => verifyBatch(f.output, "backend", "unit", options);
  assert.deepEqual(verify().manifest.counts, { failed: 1 });
  assert.throws(() => verify({ requirePassed: true }), /execution_not_passed/);
  writeFileSync(manifestPath, JSON.stringify({ ...manifest, testExitCode: 0 }));
  assert.throws(() => verify(), /exit_mismatch/);
  writeFileSync(manifestPath, JSON.stringify({ ...manifest, counts: { passed: 1 } }));
  assert.throws(() => verify(), /counts_mismatch/);
  const [name] = Object.keys(manifest.files);
  const file = join(f.output, name);
  const unsafe = JSON.stringify({ ...JSON.parse(readFileSync(file)), name: "Bearer synthetic_token" });
  writeFileSync(file, unsafe);
  manifest.files[name] = createHash("sha256").update(unsafe).digest("hex");
  writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.throws(() => verify(), /privacy_text_rejected/);
  writeFileSync(manifestPath, "{");
  assert.throws(() => verify(), SyntaxError);
});

test("Allure preserves unknown status and rejects invalid test scopes", (t) => {
  const f = fixture(t); f.add({ status: "made-up" });
  assert.deepEqual(f.collect().counts, { unknown: 1 });
  assert.throws(() => verifyBatch(f.output, "backend", "unit", { requirePassed: true }), /execution_not_passed/);
  assert.throws(() => prepareResults("production", "unit", f.base), /Invalid Allure test batch/);
});

test("CI's actual aggregate gate rejects failed, skipped and cancelled stages including reporting", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  const expression = workflow.split("\n").find((line) => line.trim().startsWith('[[ "$CHECKS"'))?.trim();
  assert.ok(expression);
  const variables = [...expression.matchAll(/\$([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]);
  assert.ok(variables.includes("REPORTING"));
  const success = Object.fromEntries(variables.map((v) => [v, "success"]));
  const evaluate = (env) => spawnSync("bash", ["-c", expression], { env, timeout: 1000 }).status;
  assert.equal(evaluate(success), 0);
  for (const variable of variables) for (const status of ["failure", "skipped", "cancelled"]) {
    assert.notEqual(evaluate({ ...success, [variable]: status }), 0);
  }
});

test("Main push metadata uses the ref name when GitHub provides an empty PR head ref", (t) => {
  const { base } = fixture(t), module = new URL("../../scripts/allure/results.mjs", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `import { prepareResults } from ${JSON.stringify(module)}; prepareResults("backend", "unit", process.argv[1]);`, base], {
    encoding: "utf8", timeout: 10_000,
    env: { PATH: process.env.PATH, GITHUB_HEAD_REF: "", GITHUB_REF_NAME: "main", GITHUB_RUN_ID: "300", GITHUB_ACTIONS: "true" }
  });
  assert.equal(child.status, 0);
  const metadata = JSON.parse(readFileSync(join(base, ".allure-raw/backend/unit/dgi-run.json")));
  assert.equal(metadata.branch, "main"); assert.equal(metadata.ciRun, "300");
});

test("PR branch metadata is safely projected in audited evidence without weakening privacy or provenance", (t) => {
  const module = new URL("../../scripts/allure/results.mjs", import.meta.url).href;
  for (const branch of ["feature/session-reliability", "fix/ask-dgi-ai-analyst-502", "fix/sk-syntheticKey12345", "fix/SYNTHETIC_SECRET_token"]) {
    const { base } = fixture(t);
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `import { prepareResults } from ${JSON.stringify(module)}; prepareResults("backend", "unit", process.argv[1]);`, base], {
      encoding: "utf8", timeout: 10_000,
      env: { PATH: process.env.PATH, GITHUB_HEAD_REF: branch, GITHUB_REF_NAME: "21/merge", GITHUB_RUN_ID: "300", GITHUB_ACTIONS: "true" }
    });
    assert.equal(child.status, 0);
    const raw = join(base, ".allure-raw/backend/unit");
    assert.equal(JSON.parse(readFileSync(join(raw, "dgi-run.json"))).branch, branch);
    writeFileSync(join(raw, "case-result.json"), JSON.stringify({ uuid: "case", name: "Synthetic quality operation", status: "failed" }));
    const manifest = collectBatch("backend", "unit", 1, base);
    const expected = branch === "feature/session-reliability" ? branch : `redacted-${createHash("sha256").update(branch).digest("hex").slice(0, 16)}`;
    assert.equal(manifest.branch, expected);
    assert.equal(collectBatch("backend", "unit", 1, base).branch, expected, "Projection is deterministic");
    const input = join(base, "allure-results/backend/unit");
    assert.deepEqual(verifyBatch(input, "backend", "unit").manifest.counts, { failed: 1 });
    assert.throws(() => verifyBatch(input, "backend", "unit", {
      source: { branch: "main", ciRun: "300", environment: "github-actions" }
    }), /provenance_rejected/);
  }
});
