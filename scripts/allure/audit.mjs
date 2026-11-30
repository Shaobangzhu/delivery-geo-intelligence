import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { auditedTrace, boundedFile, forbiddenText, hash, png, statuses } from "./results.mjs";

const digest = /^[a-f0-9]{64}$/;
const recordFile = /^([a-f0-9]{64})-(result|container)\.json$/;
const attachmentFile = /^([a-f0-9]{64})-attachment\.(png|zip)$/;
const labels = new Set(["parentSuite", "suite", "subSuite", "framework", "language", "package", "layer", "execution"]);

function requireEvidence(condition, reason) {
  if (!condition) throw new Error(`evidence_${reason}`);
}

function keys(value, required, optional = []) {
  requireEvidence(value && typeof value === "object" && !Array.isArray(value) &&
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => required.includes(key) || optional.includes(key)), "schema_rejected");
}

function auditText(value) {
  requireEvidence(typeof value === "string" && value.length <= 4000 && !forbiddenText(value) &&
    !/[<>]|https?:\/\/|(?:\/Users\/|\/home\/|[A-Z]:\\)|(?:file|mongodb(?:\+srv)?|javascript|data):|\$\{|\{\{|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(value), "privacy_text_rejected");
}

function step(value, audit, depth = 0, fields = []) {
  requireEvidence(depth <= 30, "privacy_depth_rejected");
  keys(value, ["name", "status", "steps", "attachments", ...fields], ["start", "stop", "statusDetails"]);
  auditText(value.name);
  requireEvidence(statuses.has(value.status) && Array.isArray(value.steps) && Array.isArray(value.attachments), "projection_rejected");
  for (const time of [value.start, value.stop]) {
    if (time !== undefined) requireEvidence(Number.isFinite(time) && time >= 0, "timing_rejected");
  }
  if (value.statusDetails !== undefined) {
    keys(value.statusDetails, ["message", "trace"]);
    const { message, trace } = value.statusDetails;
    auditText(message);
    auditText(trace);
    requireEvidence(/^(?:assertion_failure|timeout|test_or_setup_failure): expected\/actual values and raw diagnostics withheld by publishing policy$/.test(message) &&
      (trace === "" || trace.split("\n").every((line) => /^(?:backend\/test|frontend\/src|e2e|scripts)\/[a-zA-Z0-9_./-]+\.(?:mjs|tsx?|js):\d+(?::\d+)?$/.test(line))), "failure_details_rejected");
  }
  for (const attachment of value.attachments) {
    keys(attachment, ["name", "source", "type"]);
    const kind = audit.attachments.get(attachment.source);
    requireEvidence(audit.layer === "e2e" && (
      (kind === "png" && attachment.name === "Synthetic failure screenshot" && attachment.type === "image/png") ||
      (kind === "zip" && attachment.name === "Audited synthetic Playwright trace" &&
        /^(?:application\/zip|application\/vnd\.allure\.playwright-trace)$/.test(attachment.type))
    ), "attachment_rejected");
    audit.referenced.add(attachment.source);
    audit.count++;
  }
  for (const child of value.steps) step(child, audit, depth + 1);
}

export function verifyBatch(directory, layer, execution, { requirePassed = false, source } = {}) {
  requireEvidence(lstatSync(directory).isDirectory(), "batch_directory_rejected");
  const manifest = JSON.parse(boundedFile(join(directory, "dgi-manifest.json")));
  keys(manifest, ["schemaVersion", "commit", "branch", "ciRun", "runtime", "environment", "layer", "execution",
    "dataset", "testExitCode", "counts", "auditedAttachments", "omittedAttachments", "files"]);
  auditText(manifest.branch);
  requireEvidence(manifest.schemaVersion === 1 && manifest.layer === layer && manifest.execution === execution &&
    manifest.dataset === "synthetic-only-v1" && /^(?:[a-f0-9]{40,64}|unknown)$/.test(manifest.commit) &&
    /^[a-zA-Z0-9_./-]{1,120}$/.test(manifest.branch) && /^v\d+\.\d+\.\d+$/.test(manifest.runtime) &&
    ((manifest.environment === "local" && manifest.ciRun === "local") ||
      (manifest.environment === "github-actions" && /^\d+$/.test(manifest.ciRun))) &&
    (!source || Object.entries(source).every(([key, value]) => manifest[key] === value)), "provenance_rejected");
  requireEvidence(Number.isInteger(manifest.testExitCode) && manifest.testExitCode >= 0 && manifest.testExitCode <= 255 &&
    [manifest.auditedAttachments, manifest.omittedAttachments].every((count) => Number.isSafeInteger(count) && count >= 0), "manifest_values_rejected");
  keys(manifest.counts, [], [...statuses]);
  requireEvidence(manifest.files && typeof manifest.files === "object" && !Array.isArray(manifest.files), "inventory_rejected");
  const names = readdirSync(directory).filter((name) => name !== "dgi-manifest.json");
  requireEvidence(names.length === Object.keys(manifest.files).length && names.every((name) => Object.hasOwn(manifest.files, name)), "inventory_rejected");
  const audit = { layer, attachments: new Map(), referenced: new Set(), count: 0 };
  const records = new Map();
  for (const name of names) {
    const record = recordFile.exec(name), attachment = attachmentFile.exec(name);
    requireEvidence(record || attachment, "filename_rejected");
    const bytes = boundedFile(join(directory, name));
    requireEvidence(manifest.files[name] === hash(bytes), "digest_mismatch");
    if (record) records.set(name, JSON.parse(bytes));
    else {
      const [, id, kind] = attachment;
      requireEvidence(layer === "e2e" && id === manifest.files[name] &&
        (kind === "png" ? png(bytes) : auditedTrace(bytes)), "attachment_rejected");
      audit.attachments.set(name, kind);
    }
  }
  const counts = {}, identities = [], caseNames = new Set();
  for (const [name, value] of records) {
    const [, id, kind] = recordFile.exec(name);
    requireEvidence(value?.uuid === id, "uuid_mismatch");
    if (kind === "container") {
      keys(value, ["uuid", "name", "children", "befores", "afters"]);
      auditText(value.name);
      requireEvidence(Array.isArray(value.children) && value.children.every((child) => digest.test(child)) &&
        Array.isArray(value.befores) && Array.isArray(value.afters), "container_rejected");
      for (const hook of [...value.befores, ...value.afters]) step(hook, audit);
      continue;
    }
    step(value, audit, 0, ["uuid", "fullName", "historyId", "labels", "stage"]);
    auditText(value.fullName);
    requireEvidence(digest.test(value.historyId) && value.stage === "finished" && Array.isArray(value.labels), "identity_rejected");
    for (const label of value.labels) {
      keys(label, ["name", "value"]);
      requireEvidence(labels.has(label.name), "label_rejected");
      auditText(label.value);
    }
    for (const [key, expected] of [["layer", layer], ["execution", execution]]) {
      const scopes = value.labels.filter((label) => label.name === key);
      requireEvidence(scopes.length === 1 && scopes[0].value === expected, "scope_rejected");
    }
    counts[value.status] = (counts[value.status] ?? 0) + 1;
    identities.push(id);
    caseNames.add(value.name);
  }
  requireEvidence(audit.count === manifest.auditedAttachments && audit.referenced.size === audit.attachments.size, "attachment_inventory_mismatch");
  requireEvidence(Object.keys(counts).length === Object.keys(manifest.counts).length &&
    Object.entries(counts).every(([status, count]) => manifest.counts[status] === count), "counts_mismatch");
  requireEvidence(manifest.testExitCode !== 0 || (identities.length > 0 && !counts.failed && !counts.broken), "exit_mismatch");
  if (requirePassed) requireEvidence(manifest.testExitCode === 0 && counts.passed > 0 && !counts.unknown, "execution_not_passed");
  return { manifest, identities, caseNames };
}

export function summarizeEvidence(inputs, options = {}) {
  const executions = [], identities = new Set(), layers = new Set(), files = new Map();
  for (const { directory, layer, execution } of inputs) {
    const { manifest, identities: batchIds } = verifyBatch(directory, layer, execution, options);
    for (const id of batchIds) {
      requireEvidence(!identities.has(id), "uuid_collision");
      identities.add(id);
    }
    for (const [name, digest] of Object.entries(manifest.files)) {
      requireEvidence(!files.has(name) || files.get(name) === digest, "file_collision");
      files.set(name, digest);
    }
    if (batchIds.length) layers.add(layer);
    executions.push(manifest);
  }
  requireEvidence(identities.size > 0, "missing_results");
  requireEvidence(new Set(executions.map((m) => `${m.commit}/${m.ciRun}`)).size === 1, "mixed_sources");
  return { schemaVersion: 1, results: identities.size, layers: [...layers].sort(), partial: layers.size !== 3, executions };
}

export function localInputs(base, batches) {
  return Object.entries(batches).flatMap(([layer, executions]) => executions
    .map((execution) => ({ directory: join(base, "allure-results", layer, execution), layer, execution }))
    .filter(({ directory }) => existsSync(directory)));
}

// Exceptions from parsers and files can include untrusted evidence or local paths.
export function evidenceDiagnostic(error) {
  return /^evidence_[a-z_]+$/.test(error.message) ? error.message : "evidence_unreadable_or_malformed";
}
