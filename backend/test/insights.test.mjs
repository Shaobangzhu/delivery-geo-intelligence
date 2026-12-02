import test from "./support/scoped-test.mjs";
import { testMongoUri, TestMongoClient } from "./support/environment.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import express from "express";
import { ObjectId } from "mongodb";
import { createApp, createReferenceCoordinator } from "../dist/app.js";
import { createInsights, INSIGHT_LIMITS } from "../dist/ai/decision/insights.js";
import { insightResponseSchema } from "../dist/ai/decision/insightResponse.js";
import { registerAiRoutes } from "../dist/ai/routes.js";
import { createResponsesClient, DEFAULT_OPENAI_MODEL } from "../dist/ai/provider.js";
import { ProviderObservability } from "../dist/observability/collector.js";
import { now, local, wide, hidden, fixture, syntheticDb } from "../evals/fixtures.mjs";

const q1 = "platform_time_allocation", q2 = "profitability_diagnosis", q3 = "localized_delivery_strategy";
const mocked = (output = [], output_text = "", extra = {}) => ({ output, output_text, status: "completed",
  usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 }, ...extra });
const call = (name, args = {}, call_id = name) => ({ type: "function_call", call_id, name, arguments: JSON.stringify(args) });
const reply = (choice, recommendation, changes = {}) => mocked([], JSON.stringify({ ...choice, recommendation, ...changes }));
const baseline = (input) => JSON.parse(input.input[0].content);
const toolResults = (input) => input.input.filter(({ type }) => type === "function_call_output").map(({ output }) => JSON.parse(output));
const choice = (choices, type, text) => {
  const found = choices.find((item) => item.type === type && (!text || item.insight.includes(text)));
  assert.ok(found, `Fixture offers ${type} ${text ?? ""}`);
  return found;
};
const health = (observer) => observer.snapshot().providers.find(({ provider }) => provider === "openai");

async function execute(questionId, script, options = {}) {
  const { rows = fixture(), model = DEFAULT_OPENAI_MODEL, timeout, coordinate = createReferenceCoordinator(),
    signal = new AbortController().signal, db: providedDb, onRead } = options;
  const reads = [], requests = [], diagnostics = [];
  const observer = new ProviderObservability({ mongodb: true, arcgis_geocoding: null, openai: script !== null });
  const db = providedDb ?? syntheticDb(rows, reads, onRead);
  const provider = script && {
    create(input, signal) {
      requests.push(input);
      assert.equal(input.store, false);
      assert.equal(input.parallel_tool_calls, false);
      assert.equal(input.text.format.strict, true);
      return script(input, requests.length, signal);
    }
  };
  const run = createInsights(provider, model, (metadata) => { diagnostics.push(metadata); observer.observeAi(metadata); }, timeout);
  const { status, body } = await run(db, coordinate, questionId, randomUUID(), now, signal);
  assert.equal(body.questionId, questionId);
  assert.equal(body.version, "dgi.insights.v1");
  assert.equal(body.evidenceVersion, "dgi.decision.v1");
  assert.equal(body.requestId, diagnostics[0].requestId);
  assert.ok(insightResponseSchema.safeParse(body).success, "Response must pass the browser wire validator");
  assert.ok(body.insight.length <= 2);
  const ids = new Set(body.evidenceReferences.map(({ evidenceId }) => evidenceId));
  for (const id of body.recommendation?.evidenceIds ?? []) assert.ok(ids.has(id));
  for (const point of body.diagram.chart.series.flatMap(({ points }) => points)) assert.ok(ids.has(point.evidenceId));
  return { status, body, reads, requests, metadata: diagnostics[0], health: health(observer) };
}

test("configuration rejects absent keys and invalid model IDs", () => {
  assert.equal(createResponsesClient(undefined, "mock"), null);
  assert.equal(createResponsesClient("synthetic", "invalid model"), null);
});

test("insights Q1 selects paired offers and uses the validated next-week crossover", async () => {
  const { body, reads, requests, health: observed } = await execute(q1, async (input, turn) => {
    assert.equal(baseline(input).baseline.platformExposure, "unavailable");
    assert.deepEqual(input.tools.map((tool) => tool.name), ["paired_offers"]);
    assert.equal(input.reasoning, undefined);
    if (turn === 1) return mocked([call("paired_offers")]);
    const [paired] = toolResults(input);
    assert.equal(paired.evidence.windows[0].pairedObservationCount, 3);
    return reply(choice(paired.choices, "paired_offers", "lunch"), { type: "balanced_platform_test", window: "lunch" });
  });
  assert.equal(body.narrativeSource, "ai");
  assert.equal(observed.status, "operational");
  assert.deepEqual(reads, ["deliverySessions", "deliveries"]);
  assert.equal(requests.length, 2);
  assert.equal(body.recommendation.schedule.length, 10);
  assert.equal(body.recommendation.schedule.filter((slot) => slot.primaryPlatform === "uber_eats").length, 5);
  for (const slot of body.recommendation.schedule) {
    assert.ok(slot.date >= body.analysisScope.targetWeek.startDate && slot.date < body.analysisScope.targetWeek.endDateExclusive);
    assert.deepEqual([slot.startLocal, slot.endLocal], slot.window === "lunch" ? ["11:00", "12:30"] : ["16:00", "17:30"]);
  }
  assert.match(body.insight[0], /cannot establish offer rates or platform superiority/);
});

test("insights Q1 changes the focus and action for different evidence", async () => {
  const script = async (input) => {
    const { choices } = baseline(input);
    const payout = choice(choices, "completed_payout");
    const window = payout.insight.includes("dinner") ? "dinner" : "lunch";
    return reply(payout, { type: window === "lunch" ? "balanced_platform_test" : "record_platform_exposure", window });
  };
  const first = await execute(q1, script);
  const changed = await execute(q1, script, { rows: fixture({ window: "dinner" }) });
  assert.deepEqual(first.body.recommendation.parameters, { type: "balanced_platform_test", window: "lunch" });
  assert.deepEqual(changed.body.recommendation.parameters, { type: "record_platform_exposure", window: "dinner" });
  assert.equal(changed.body.recommendation.schedule, undefined);
  assert.match(changed.body.recommendation.text, /weekdays during dinner \(16:00–17:30\) local time/);
  const empty = await execute(q1, async (input) => reply(choice(baseline(input).choices, "coverage_only"),
    { type: "record_platform_exposure", window: null }), { rows: fixture({ count: 0 }) });
  assert.equal(empty.body.dataAvailability, "unavailable");
  assert.equal(empty.body.recommendation.parameters.window, null);
});

test("insights Q2 checks the recorded premise and bounds possible factors to matched cohorts", async () => {
  const result = await execute(q2, async (input, turn) => {
    assert.equal(baseline(input).premiseStatus, "verified_profit_decline");
    if (turn === 1) return mocked([call("matched_cost_components")]);
    if (turn === 2) return mocked([call("strategy_comparison", { strategy: local })]);
    const [costs, mix] = toolResults(input);
    assert.equal(costs.evidence[1].drivenMiles.value, 90);
    assert.ok(choice(mix.choices, "possible_factor", "strategy’s share"));
    assert.ok(choice(costs.choices, "possible_factor", "driven miles"));
    return reply(choice(costs.choices, "possible_factor", "modeled vehicle costs"), { type: "repeat_matched_sessions", focus: "vehicle_cost" });
  });
  assert.equal(result.body.narrativeSource, "ai");
  assert.match(result.body.insight[0], /payout rose while modeled economic profit per session hour fell/);
  assert.match(result.body.insight[1], /plausible contributor/);
  assert.equal(result.requests[2].tool_choice, "none");
  assert.equal(result.body.diagnostics.providerCallCount, 3);
  assert.equal(result.body.diagnostics.toolCallCount, 2);
  assert.deepEqual(result.reads, ["deliverySessions", "deliveries", "vehicleEconomics"]);
});

test("insights Q2 distinguishes a contradicted premise, payout/mileage/time observations, and insufficient evidence", async () => {
  const structuredCoverage = async (input) => reply(choice(baseline(input).choices, "coverage_only"), { type: "audit_session_coverage" });
  const contradicted = await execute(q2, structuredCoverage, { rows: fixture({ payout: 100, recentMiles: 1 }) });
  assert.equal(contradicted.body.premiseStatus, "premise_not_supported");
  const partial = await execute(q2, async (input) => {
    const observed = choice(baseline(input).choices, "observed_change", "session hours");
    return reply(observed, { type: "repeat_matched_sessions", focus: "time" });
  }, { rows: fixture({ complete: false }) });
  assert.equal(partial.body.premiseStatus, "observed_changes_only");
  assert.equal(partial.body.dataAvailability, "partial");
  assert.ok(partial.body.diagram.chart.series.find(({ key }) => key === "economic_profit").points.every(({ value }) => value === null));
  const insufficient = await execute(q2, structuredCoverage, { rows: fixture({ previousCount: 0 }) });
  assert.equal(insufficient.body.premiseStatus, "insufficient_evidence");
  const heldPayout = await execute(q2, structuredCoverage, { rows: fixture({ payout: 12 }) });
  assert.equal(heldPayout.body.premiseStatus, "verified_profit_decline");
  assert.match(heldPayout.body.insight[0], /payout held steady or fell/);
});

test("insights Q3 uses independent pickup evidence and like-for-like session guardrails", async () => {
  const rows = fixture();
  const prior = JSON.stringify(rows);
  const { body, requests, reads } = await execute(q3, async (input, turn) => {
    if (turn === 1) return mocked([call("strategy_comparison", { strategy: local }), call("strategy_dayparts", { strategy: local })]);
    const [comparison, daypart] = toolResults(input);
    assert.equal(comparison.evidence.recent.strategy, local);
    assert.equal(daypart.evidence.group.windows[0].eligibleSessionCount, 3);
    return reply(choice(daypart.choices, "session_daypart", "lunch"), { type: "localized_pilot",
      clusterEvidenceId: baseline(input).baseline.clusters[0].evidenceId, strategy: local, window: "lunch" });
  }, { rows });
  assert.equal(body.narrativeSource, "ai");
  assert.deepEqual(body.recommendation.guardrails, { minimumPayoutPerSessionHour: 20, maximumDrivenMilesPerSessionHourExclusive: 30 });
  assert.match(body.recommendation.text, /11:00–12:30/);
  assert.equal(body.recommendation.parameters.clusterEvidenceId, body.diagram.pickupMap.clusters[0].evidenceId);
  const [area] = body.diagram.pickupMap.rankedAreas;
  assert.equal(area.clusterEvidenceId, body.recommendation.parameters.clusterEvidenceId);
  assert.notEqual(area.clusterEvidenceId, area.metricEvidenceId);
  assert.ok(body.recommendation.evidenceIds.includes(area.metricEvidenceId));
  const ungrounded = structuredClone(body);
  ungrounded.recommendation.evidenceIds = ungrounded.recommendation.evidenceIds.filter((id) => id !== area.metricEvidenceId);
  assert.ok(!insightResponseSchema.safeParse(ungrounded).success);
  assert.deepEqual(reads, ["deliverySessions", "deliveries", "merchants", "vehicleEconomics"]);
  for (const value of [...Object.values(hidden).filter((item) => typeof item === "string"),
    "10.12345", "9.12345", "7.12345", "coordinates", rows.merchants[0]._id.toHexString(), "vehicleName", "cellId", "browserMap", "rankedAreas"]) {
    assert.ok(!JSON.stringify(requests).includes(value), `Provider projection excludes ${value}`);
  }
  assert.equal(JSON.stringify(rows), prior);
});

async function rankedPickupResult(eligibleCount) {
  const rows = fixture({ count: 1, previousCount: 0 });
  const pickup = rows.deliveries[0];
  rows.deliveries = [];
  rows.merchants = Array.from({ length: eligibleCount + 1 }, (_, index) => {
    const _id = new ObjectId();
    const longitude = (index + 0.5) / 50;
    const eligible = index < eligibleCount;
    for (let observation = 0; observation < (eligible ? 4 : 2); observation++) {
      rows.deliveries.push({ ...pickup, _id: new ObjectId(), sessionId: undefined, merchantId: _id,
        payout: observation === 3 ? null : 18 - index, distanceMiles: 2 });
    }
    return { _id, location: { type: "Point", coordinates: [longitude, 0] } };
  });
  // Tie the highest two rates to exercise ID-based joining without positional assumptions.
  if (eligibleCount > 1) {
    for (const pickup of rows.deliveries.slice(4, 7)) pickup.payout = 18;
  }
  const { body, requests } = await execute(q3, async (input) => reply(choice(baseline(input).choices, "coverage_only"),
    { type: "collect_local_session_data" }), { rows });
  return { body, analysis: baseline(requests[0]).baseline, rows };
}

test("Q3 wire rankings link eligible cluster and metric evidence across reordering, tied rates, and the 12-area limit", async () => {
  for (const count of [0, 1, 4, 12]) {
    const { body, analysis, rows } = await rankedPickupResult(count);
    const { rankedAreas, clusters } = body.diagram.pickupMap;
    const points = body.diagram.chart.series[0].points;
    assert.equal(rankedAreas.length, count);
    assert.equal(clusters.length, Math.min(count + 1, 12));
    if (count > 1) assert.equal(points[0].value, points[1].value);
    for (const [index, association] of rankedAreas.entries()) {
      const { clusterEvidenceId, metricEvidenceId, number } = association;
      assert.equal(number, index + 1);
      const facts = analysis.clusters.find(({ evidenceId }) => evidenceId === clusterEvidenceId);
      assert.ok(facts.eligibleForComparison);
      assert.equal(metricEvidenceId, facts.payoutPerRecordedMile.evidenceId);
      const cluster = clusters.find(({ evidenceId }) => evidenceId === clusterEvidenceId);
      assert.equal(cluster.merchants[0].merchantId, rows.merchants[index]._id.toHexString());
      const metric = body.evidenceReferences.find(({ evidenceId }) => evidenceId === metricEvidenceId).metric;
      assert.deepEqual([metric.sampleCount, metric.excludedCount], [3, 1]);
    }
    const reordered = structuredClone(body);
    reordered.diagram.pickupMap.rankedAreas.reverse();
    reordered.diagram.pickupMap.clusters.reverse();
    reordered.diagram.chart.series[0].points.reverse();
    assert.ok(insightResponseSchema.safeParse(reordered).success);
  }
});

test("Q3 wire validation rejects incomplete, duplicate, invalid and ambiguous ranked area links", async () => {
  const { body } = await rankedPickupResult(4);
  const corruptions = [
    (areas) => areas.pop(),
    (areas) => { areas[1].number = 1; },
    (areas) => { areas[1].number = 5; },
    (areas) => { areas[1].clusterEvidenceId = areas[0].clusterEvidenceId; },
    (areas) => { areas[1].metricEvidenceId = areas[0].metricEvidenceId; },
    (areas) => { areas[1].clusterEvidenceId = areas[0].metricEvidenceId; },
    (areas) => { areas[1].metricEvidenceId = areas[0].clusterEvidenceId; },
    (areas) => { areas[0].merchantCoordinates = [0, 0]; }
  ];
  for (const corrupt of corruptions) {
    const invalid = structuredClone(body);
    corrupt(invalid.diagram.pickupMap.rankedAreas);
    assert.ok(!insightResponseSchema.safeParse(invalid).success);
  }
  const invalid = structuredClone(body);
  const rateId = invalid.diagram.pickupMap.rankedAreas[0].metricEvidenceId;
  invalid.evidenceReferences.find(({ evidenceId }) => evidenceId === rateId).metric.sampleCount = 2;
  assert.ok(!insightResponseSchema.safeParse(invalid).success);
  delete body.diagram.pickupMap.rankedAreas;
  assert.ok(insightResponseSchema.safeParse(body).success);
});

test("insights Q3 falls back to a data collection action when a pilot lacks local evidence", async () => {
  const result = await execute(q3, async (input) => reply(choice(baseline(input).choices, "coverage_only"),
    { type: "collect_local_session_data" }), { rows: fixture({ count: 2 }) });
  assert.equal(result.body.narrativeSource, "ai");
  assert.match(result.body.insight[0], /too few eligible pickup observations/);
  assert.equal(result.body.recommendation.parameters.type, "collect_local_session_data");
});

const invalidSelections = [
  ["unknown evidence", "ungrounded_answer", { evidenceIds: [`${randomUUID()}:e1`] }],
  ["unsupported qualitative claim", "ungrounded_answer", { insight: "Uber Eats is the superior platform." }],
  ["arbitrary numbers", "ungrounded_answer", { insight: "The platform recorded 999 offers." }],
  ["unsupported claim type", "invalid_final_response", { type: "platform_superiority" }],
  ["invalid uncertainty", "ungrounded_answer", { uncertainty: "hypothesis" }],
  ["extra output field", "invalid_final_response", { address: "SYNTHETIC_PRIVATE" }],
  ["extra recommendation field", "invalid_final_response", { recommendation: { type: "balanced_platform_test", window: "lunch", date: "2026-03-22" } }],
  ["unsupported operating window", "invalid_final_response", { recommendation: { type: "balanced_platform_test", window: "breakfast" } }],
  ["claim for a different window", "invalid_recommendation", { recommendation: { type: "balanced_platform_test", window: "dinner" } }],
  ["recommendation from another scenario", "invalid_recommendation", { recommendation: { type: "audit_session_coverage" } }]
];
for (const [label, outcome, changes] of invalidSelections) test(`insights rejects ${label} and preserves a truthful summary`, async () => {
  const result = await execute(q1, async (input) => reply(choice(baseline(input).choices, "recorded_offers"),
    { type: "balanced_platform_test", window: "lunch" }, changes));
  assert.equal(result.body.diagnostics.outcome, outcome);
  assert.equal(result.body.narrativeSource, "deterministic");
  assert.match(result.body.insight[0], /^Data summary/);
  assert.equal(result.body.recommendation, null);
  assert.ok(result.body.diagram.chart.series.length);
  assert.equal(result.health.status, "unavailable");
  assert.equal(result.health.lastErrorCategory, "invalid_response");
});

test("insights validates the cluster and requires an eligible retrieved benchmark for a proposed pilot", async () => {
  const rows = fixture();
  for (const scenario of ["unknown", "unread", "ineligible"]) {
    const result = await execute(q3, async (input, turn) => {
      const { baseline: source, choices } = baseline(input);
      const cluster = choice(choices, "pickup_cluster");
      if (turn === 1 && scenario !== "unread") return mocked([call("strategy_dayparts", { strategy: scenario === "ineligible" ? wide : local })]);
      return reply(cluster, { type: "localized_pilot", clusterEvidenceId: scenario === "unknown" ? `${randomUUID()}:e1` : source.clusters[0].evidenceId,
        strategy: scenario === "ineligible" ? wide : local, window: "lunch" });
    }, { rows });
    assert.equal(result.body.diagnostics.outcome, "invalid_recommendation");
    assert.equal(result.body.recommendation, null);
  }
});

const invalidCalls = [
  ["cross-scenario tool", "unknown_tool", [call("strategy_comparison", { strategy: local })]],
  ["external tool", "unknown_tool", [call("web_search")]],
  ["tool with extra arguments", "invalid_tool_arguments", [call("paired_offers", { window: "lunch" })]],
  ["malformed JSON arguments", "invalid_tool_arguments", [{ ...call("paired_offers"), arguments: "{" }]],
  ["oversized tool argument", "invalid_tool_arguments", [{ ...call("paired_offers"), arguments: " ".repeat(300) }]],
  ["invalid tool call identifier", "invalid_tool_call", [call("paired_offers", {}, "")]],
  ["tool call not completed", "invalid_tool_call", [{ ...call("paired_offers"), status: "incomplete" }]],
  ["duplicate call identifier", "invalid_tool_call", [call("paired_offers"), call("paired_offers")]],
  ["duplicate tool and arguments", "duplicate_tool", [call("paired_offers"), call("paired_offers", {}, "unique")]],
  ["excess calls in the same round", "tool_limit", Array.from({ length: 5 }, (_, i) => call("paired_offers", {}, String(i)))]
];
for (const [label, outcome, calls] of invalidCalls) test(`insights rejects ${label} before executing the batch`, async () => {
  const result = await execute(q1, async () => mocked(calls));
  assert.equal(result.body.diagnostics.outcome, outcome);
  assert.equal(result.body.diagnostics.toolCallCount, 0);
  assert.equal(result.body.diagnostics.providerCallCount, 1);
  assert.equal(result.body.recommendation, null);
});

test("insights enforces the four tools, two rounds and three provider calls across continuations", async () => {
  assert.equal(INSIGHT_LIMITS.timeoutMs, 30_000);
  for (const exceed of [true, false]) {
    const result = await execute(q2, async (input, turn) => {
      if (turn === 1) return mocked([call("matched_cost_components"), call("strategy_comparison", { strategy: local })]);
      if (turn === 2) return mocked([call("strategy_comparison", { strategy: wide }, "wide"), call("strategy_comparison", { strategy: "other" }, "other")]);
      assert.equal(input.tool_choice, "none");
      assert.equal(input.tools.length, 0);
      return exceed ? mocked([call("strategy_comparison", { strategy: "unclassified" }, "excess")])
        : reply(choice(baseline(input).choices, "coverage_only"), { type: "audit_session_coverage" });
    });
    assert.equal(result.metadata.providerCallCount, 3);
    assert.equal(result.metadata.toolCallCount, 4);
    assert.equal(result.metadata.outcome, exceed ? "tool_limit" : "success");
  }
});

test("insights recognizes explicitly configured reasoning models and replays encrypted state only", async () => {
  const encrypted = "ZW5jcnlwdGVk";
  const result = await execute(q1, async (input, turn) => {
    assert.deepEqual(input.reasoning, { effort: "low" });
    assert.deepEqual(input.include, ["reasoning.encrypted_content"]);
    assert.equal(input.max_output_tokens, INSIGHT_LIMITS.reasoningOutputTokens);
    if (turn === 1) return mocked([{ type: "reasoning", id: "rs_state", summary: [{ text: "SYNTHETIC_PRIVATE_REASONING" }],
      encrypted_content: encrypted }, call("paired_offers")], "", { usage: { input_tokens: 100, output_tokens: 2_000, total_tokens: 2_100, output_tokens_details: { reasoning_tokens: 1_950 } } });
    assert.ok(input.input.find(({ type }) => type === "reasoning").encrypted_content === encrypted);
    assert.ok(!JSON.stringify(input).includes("SYNTHETIC_PRIVATE_REASONING"));
    return reply(choice(toolResults(input)[0].choices, "paired_offers", "lunch"), { type: "balanced_platform_test", window: "lunch" });
  }, { model: "o4-mini-2025-04-16" });
  assert.equal(result.body.narrativeSource, "ai");
  assert.equal(result.metadata.outputTokens, 2050);
  assert.equal(result.metadata.providerUsage[0].output_tokens_details.reasoning_tokens, 1950);
  assert.equal(JSON.stringify(result.body).includes(encrypted), false);
});

test("insights rejects oversized continuation input before making another provider call", async () => {
  const result = await execute(q2, async (_input, turn) => mocked([
    { type: "reasoning", id: `rs_${turn}`, encrypted_content: "a".repeat(12_000) },
    turn === 1 ? call("matched_cost_components") : call("strategy_comparison", { strategy: local })
  ]), { model: "gpt-5-mini" });
  assert.equal(result.body.diagnostics.outcome, "provider_budget_limit");
  assert.equal(result.metadata.providerCallCount, 2);
  assert.equal(result.body.narrativeSource, "deterministic");
});

test("insights falls back on malformed protocol, malformed final, refusal, and usage overflows", async () => {
  const cases = [
    [mocked([], "{"), "invalid_final_response"],
    [mocked([], " ".repeat(3001)), "invalid_final_response"],
    [mocked([{ type: "message", content: [null] }]), "invalid_provider_response"],
    [mocked([null]), "invalid_provider_response"],
    [mocked([{ type: "message", content: [{ type: "refusal", refusal: "PRIVATE_REFUSAL" }] }, call("paired_offers")]), "provider_refusal"],
    [mocked([], "", { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }), "incomplete_provider_response"],
    [mocked([], "", { status: "PRIVATE_STATUS", incomplete_details: { reason: "PRIVATE_REASON" } }), "incomplete_provider_response"],
    [mocked([], "", { usage: { input_tokens: -1 } }), "invalid_provider_response"],
    [mocked([], "", { usage: { input_tokens: 50_000, output_tokens: 20, total_tokens: 50_020 } }), "provider_budget_limit"],
    [mocked([], "", { usage: { input_tokens: 100, output_tokens: 1000, total_tokens: 1100 } }), "provider_budget_limit"],
    [mocked([], "", { usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120, output_tokens_details: { reasoning_tokens: 30 } } }), "provider_budget_limit"],
    [mocked([{ type: "reasoning", id: "rs_x", encrypted_content: "x" }, call("paired_offers")]), "invalid_provider_response"]
  ];
  for (const [response, outcome] of cases) {
    const result = await execute(q1, async () => response);
    assert.equal(result.body.diagnostics.outcome, outcome);
    assert.equal(result.body.recommendation, null);
    assert.equal(result.metadata.providerCallCount, 1);
    assert.doesNotMatch(JSON.stringify([result.body, result.metadata]), /PRIVATE_REFUSAL|PRIVATE_STATUS|PRIVATE_REASON/);
    if (response.status === "incomplete") assert.equal(result.metadata.incompleteReason, "max_output_tokens");
  }
});

test("insights keeps database and provider failures distinct with no retries or fabricated results", async () => {
  const missing = await execute(q1, null);
  assert.equal(missing.body.diagnostics.outcome, "configuration_missing");
  assert.equal(missing.health.status, "not_configured");
  const failed = await execute(q1, async () => { throw Object.assign(new Error("PRIVATE_FAILURE"), { status: 429 }); });
  assert.equal(failed.body.diagnostics.providerFailureCategory, "rate_limit");
  assert.equal(failed.body.diagnostics.providerCallCount, 1);
  assert.equal(failed.health.status, "unavailable");
  assert.ok(!JSON.stringify(failed.body).includes("PRIVATE_FAILURE"));
  const broken = await execute(q1, async () => assert.fail("Provider must not get invalid evidence"),
    { onRead: () => { throw new Error("PRIVATE_DB_FAILURE"); } });
  assert.equal(broken.status, 503);
  assert.equal(broken.body.dataAvailability, "unavailable");
  assert.deepEqual(broken.body.evidenceReferences, []);
  assert.deepEqual(broken.body.diagram.chart.series, []);
  assert.equal(broken.health.status, "not_yet_verified");
});

test("insights uses one deadline spanning a queued capture and provider calls and ignores late results", async () => {
  const provider = Promise.withResolvers();
  let signal;
  const result = await execute(q1, async (input, _turn, activeSignal) => {
    signal = activeSignal;
    await provider.promise;
    return reply(choice(baseline(input).choices, "coverage_only"), { type: "record_platform_exposure", window: null });
  }, { timeout: 40, coordinate: async (read) => { await delay(10); return read(); } });
  assert.equal(signal.aborted, true);
  assert.equal(result.body.diagnostics.outcome, "provider_timeout");
  assert.equal(result.body.recommendation, null);
  assert.equal(result.health.lastErrorCategory, "timeout");
  const queued = Promise.withResolvers();
  const timedOut = await execute(q1, async () => assert.fail("Timed-out capture must never call provider"),
    { timeout: 15, coordinate: async (read) => { await queued.promise; return read(); } });
  assert.equal(timedOut.status, 503);
  assert.equal(timedOut.body.diagnostics.outcome, "evidence_timeout");
  queued.resolve();
  provider.resolve();
  await delay(0);
  assert.deepEqual(timedOut.reads, []);
  assert.equal(result.body.narrativeSource, "deterministic");
});

async function withServer(app, operation) {
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const request = (path, body, init) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), ...init
    });
    return await operation(request);
  } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}

test("insights validates the endpoint body before reads or provider access and returns 404 for the retired endpoint", async () => {
  const app = express();
  app.use(express.json());
  let reads = 0, providerCalls = 0;
  const db = { collection() { reads++; throw new Error("unexpected read"); } };
  const insights = createInsights({ async create() { providerCalls++; return mocked(); } }, "scripted");
  registerAiRoutes(app, db, createReferenceCoordinator(), insights);
  await withServer(app, async (request) => {
    for (const body of [{ question: "free-form" }, { questionId: q1, instructions: "arbitrary" }, { questionId: "Q1" },
      { questionId: [q1] }, { questionId: ` ${q1}` }, { questionId: {} }, [q1], {}]) {
      const response = await request("/api/ai/insights", body);
      assert.equal(response.status, 400);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal((await response.json()).code, "invalid_question");
    }
    const legacy = await request("/api/ai/ask", { question: "How efficient were my sessions?" });
    assert.equal(legacy.status, 404);
  });
  assert.equal(reads, 0);
  assert.equal(providerCalls, 0);
});

test("insights never renders an abandoned HTTP response or accepts evidence carried across requests", async () => {
  const app = express();
  app.use(express.json());
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), observed = Promise.withResolvers();
  let selection, providerSignal, turns = 0;
  const observer = new ProviderObservability({ mongodb: true, arcgis_geocoding: null, openai: true });
  const insights = createInsights({ async create(input, signal) {
    turns++;
    if (turns === 1) {
      providerSignal = signal;
      selection = choice(baseline(input).choices, "recorded_offers");
      entered.resolve();
      await release.promise;
    }
    return reply(selection, { type: "balanced_platform_test", window: "lunch" });
  } }, "scripted", (metadata) => { observer.observeAi(metadata); observed.resolve(metadata); });
  registerAiRoutes(app, syntheticDb(fixture()), createReferenceCoordinator(), insights, () => now);
  await withServer(app, async (request) => {
    const controller = new AbortController();
    const first = assert.rejects(request("/api/ai/insights", { questionId: q1 }, { signal: controller.signal }), { name: "AbortError" });
    await entered.promise;
    controller.abort();
    await first;
    assert.equal((await observed.promise).outcome, "request_cancelled");
    assert.equal(providerSignal.aborted, true);
    assert.equal(health(observer).status, "not_yet_verified");
    release.resolve();
    const second = await request("/api/ai/insights", { questionId: q1 });
    const body = await second.json();
    assert.equal(body.diagnostics.outcome, "ungrounded_answer");
    assert.equal(body.recommendation, null);
  });
});

test.integration("production HTTP captures once, releases the read coordinator, and keeps later writes out of tool evidence", async () => {
  const mongo = new TestMongoClient(testMongoUri);
  const db = mongo.db(`insights_test_${randomUUID().replaceAll("-", "")}`);
  const rows = fixture({ previousCount: 0 });
  try {
    await db.collection("deliverySessions").insertMany(rows.deliverySessions.map(
      ({ _id, startedAt, endedAt, strategy, totalDrivenMiles, tripsOfferedByPlatform, notes }) =>
        ({ _id, startedAt, endedAt, strategy, totalDrivenMiles, tripsOfferedByPlatform, notes })));
    await db.collection("deliveries").insertMany(rows.deliveries);
    const waiting = Promise.withResolvers(), release = Promise.withResolvers();
    let turn = 0;
    const insights = createInsights({ async create(input) {
      if (++turn === 1) {
        waiting.resolve();
        await release.promise;
        return mocked([call("paired_offers")]);
      }
      const [{ choices, evidence }] = toolResults(input);
      assert.equal(evidence.windows[0].platforms[0].recordedOffers.value, 21);
      return reply(choice(choices, "paired_offers"), { type: "balanced_platform_test", window: "lunch" });
    } }, "scripted", undefined, 2_500);
    const geocode = () => assert.fail("No geocoding needed");
    const app = createApp(db, geocode, geocode, () => now, undefined, insights);
    await withServer(app, async (request) => {
      const pending = request("/api/ai/insights", { questionId: q1 });
      await waiting.promise;
      let patch;
      try {
        const id = rows.deliverySessions[0]._id.toHexString();
        patch = await request(`/api/delivery-sessions/${id}`, { tripsOfferedByPlatform: { uber_eats: 500 } },
          { method: "PATCH", signal: AbortSignal.timeout(1_500) });
      } finally {
        release.resolve();
        await pending;
      }
      assert.equal(patch.status, 200);
      const hit = await pending;
      assert.equal(hit.status, 200);
      const body = await hit.json();
      assert.equal(body.narrativeSource, "ai");
      assert.equal(body.evidenceReferences.find(({ label }) => label === "Uber Eats paired lunch recorded offers").metric.value, 21);
      assert.equal((await db.collection("deliverySessions").findOne({ _id: rows.deliverySessions[0]._id })).tripsOfferedByPlatform.uber_eats, 500);
    });
  } finally { try { await db.dropDatabase(); } finally { await mongo.close(); } }
});
