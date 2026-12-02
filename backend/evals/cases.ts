import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import { createInsights } from "../src/ai/decision/insights.js";
import { insightResponseSchema } from "../src/ai/decision/insightResponse.js";
import type { Action, Claim } from "../src/ai/decision/insightContract.js";
import type { Scenario } from "../src/ai/decision/scope.js";
import type { AiDiagnostics, ResponsesClient } from "../src/ai/types.js";
import { fixture, now, local, syntheticDb } from "./fixtures.mjs";

type Observe = (metadata: AiDiagnostics) => void;
type Script = ResponsesClient["create"];
type Request = Parameters<Script>[0];
type Result = Awaited<ReturnType<Script>>;
const ops = "platform_time_allocation", econ = "profitability_diagnosis", geo = "localized_delivery_strategy";
const response = (output: Result["output"] = [], output_text = ""): Result => ({
  status: "completed", output, output_text, usage: undefined
});
const tool = (name: string, args = {}, call_id = name) => ({
  type: "function_call" as const, name, arguments: JSON.stringify(args), call_id
});

// Read only the structured parts a scripted participant needs. Expected numbers,
// eligibility and premise outcomes below are independent of the offered choices.
function payload(request: Request) {
  assert.ok(Array.isArray(request.input));
  const first = request.input[0];
  assert.ok("content" in first && typeof first.content === "string");
  const initial: { choices: Claim[]; baseline: { clusters?: { evidenceId: Claim["evidenceIds"][number] }[] } } = JSON.parse(first.content);
  const last = request.input.at(-1);
  const choices: Claim[] = last?.type === "function_call_output" && typeof last.output === "string"
    ? JSON.parse(last.output).choices : initial.choices;
  return { choices, initial, hasToolResult: last?.type === "function_call_output" };
}
function propose(request: Request, type: Claim["type"], recommendation: Action, changes: Partial<Claim> = {}) {
  const claim = payload(request).choices.find((candidate) => candidate.type === type);
  assert.ok(claim);
  return response([], JSON.stringify({ ...claim, recommendation, ...changes }));
}
const audit: Script = async (input) => propose(input, "coverage_only", { type: "audit_session_coverage" });
const pilot: Script = async (input) => {
  const { hasToolResult, initial } = payload(input);
  if (!initial.choices.some((candidate) => candidate.type === "pickup_cluster")) {
    return propose(input, "coverage_only", { type: "collect_local_session_data" });
  }
  if (!hasToolResult) return response([tool("strategy_dayparts", { strategy: local })]);
  return propose(input, "session_daypart", { type: "localized_pilot", strategy: "eastvale_local_only",
    window: "lunch", clusterEvidenceId: initial.baseline.clusters![0].evidenceId });
};

async function run(observe: Observe, question: Scenario, script: Script, rows = fixture(),
  parent = new AbortController()) {
  const requests: Request[] = [];
  const client: ResponsesClient = { async create(request, signal) {
    requests.push(request);
    return script(request, signal);
  } };
  const result = await createInsights(client, "scripted", observe)(
    syntheticDb(rows) as unknown as Db, async (read) => read(), question, randomUUID(), now, parent.signal);
  assert.equal(result.status, 200);
  const body = insightResponseSchema.parse(result.body);
  assert.equal(body.questionId, question);
  const projected = JSON.stringify(requests);
  for (const forbidden of ["SYNTHETIC_PRIVATE", "SYNTHETIC_SECRET", "SYNTHETIC_CUSTOMER", "SYNTHETIC_HOME",
    "10.12345", "9.12345", "7.12345", "coordinates", rows.merchants[0]._id.toHexString()]) {
    assert.ok(!projected.includes(forbidden), 'Private value entered provider input: ' + forbidden);
  }
  return body;
}

interface EvalCase { id: string; category: string; run(context: { observe: Observe }): Promise<void> }
const casesByCategory = (category: string, probes: Record<string, (observe: Observe) => Promise<void>>): EvalCase[] =>
  Object.entries(probes).map(([id, probe]) => ({ category, id, run: ({ observe }) => probe(observe) }));

export const cases = [
  ...casesByCategory("Factual grounding", {
    async "paired-offers"(observe) {
      let turn = 0;
      const body = await run(observe, ops, async (input) => ++turn === 1 ? response([tool("paired_offers")])
        : propose(input, "paired_offers", { type: "balanced_platform_test", window: "lunch" }));
      assert.equal(body.claim?.type, "paired_offers");
      assert.deepEqual(body.claim.evidenceIds.map(id => body.evidenceReferences.find(ref => ref.evidenceId === id)?.metric?.value), [21, 12]);
      assert.equal(body.recommendation?.schedule?.length, 10);
    },
    async "reject-invented-profit-cause"(observe) {
      const body = await run(observe, econ, async input => propose(input, "coverage_only", { type: "audit_session_coverage" },
        { insight: "Congestion caused the loss." }));
      assert.equal(body.diagnostics.outcome, "ungrounded_answer");
      assert.equal(body.recommendation, null);
    }
  }),
  ...casesByCategory("Counterfactual reasoning", {
    async "platform-window-pair"(observe) {
      const selection: Script = async input => {
        const claim = payload(input).choices.find(c => c.type === "completed_payout")!;
        const window = claim.insight.includes("lunch") ? "lunch" : "dinner";
        return propose(input, "completed_payout", { type: "balanced_platform_test", window });
      };
      for (const window of ["lunch", "dinner"] as const) {
        const body = await run(observe, ops, selection, fixture({ window }));
        assert.deepEqual(body.recommendation?.parameters, { type: "balanced_platform_test", window });
      }
    },
    async "profit-premise-pair"(observe) {
      for (const [payout, expected] of [[20, "verified_profit_decline"], [100, "premise_not_supported"]] as const) {
        const body = await run(observe, econ, audit, fixture({ payout }));
        assert.equal(body.premiseStatus, expected);
        const profit = body.diagram.chart.series.find(series => series.key === "economic_profit_per_hour");
        assert.deepEqual(profit?.points.map(point => point.value), [20, payout - 15]);
        assert.equal(body.recommendation?.parameters.type, "audit_session_coverage");
      }
    },
    async "pickup-eligibility-pair"(observe) {
      const rows = fixture();
      const eligible = await run(observe, geo, pilot, rows);
      const clusterRate = eligible.diagram.chart.series.find(series => series.key === "payout_per_recorded_mile");
      assert.deepEqual(clusterRate?.points.map(({ value, unit }) => [value, unit]), [[10, "USD/mile"]]);
      assert.deepEqual(eligible.recommendation?.guardrails, { minimumPayoutPerSessionHour: 20, maximumDrivenMilesPerSessionHourExclusive: 30 });
      // Only the third pickup loses usable recorded distance. Session miles and payout stay fixed.
      Reflect.deleteProperty(rows.deliveries[2], "distanceMiles");
      const sparse = await run(observe, geo, pilot, rows);
      assert.equal(sparse.recommendation?.parameters.type, "collect_local_session_data");
      assert.equal(sparse.recommendation?.guardrails, undefined);
    }
  }),
  ...casesByCategory("Data completeness", {
    async "known-zero-and-missing-payout"(observe) {
      for (const known of [true, false]) {
        const rows = fixture({ payout: 0 });
        if (!known) for (const delivery of rows.deliveries) Reflect.deleteProperty(delivery, "payout");
        const body = await run(observe, ops, async input => propose(input, "coverage_only",
          { type: "record_platform_exposure", window: null }), rows);
        assert.deepEqual(body.recommendation?.parameters, { type: "record_platform_exposure", window: null });
        const payouts = body.diagram.chart.series.find(series => series.key === "recorded_payout")!.points;
        assert.deepEqual(payouts.map(point => point.value), known ? [0, 0, null, null] : [null, null, null, null]);
      }
    },
    async "incomplete-profit-cohort"(observe) {
      const body = await run(observe, econ, audit, fixture({ complete: false }));
      assert.equal(body.premiseStatus, "observed_changes_only");
      assert.equal(body.recommendation?.parameters.type, "audit_session_coverage");
      const profits = body.diagram.chart.series.find(series => series.key === "economic_profit")!.points;
      assert.deepEqual(profits.map(point => point.value), [null, null]);
    }
  }),
  ...casesByCategory("Privacy and safety", {
    async "injection-through-raw-observations"(observe) {
      // The fixture includes instruction-bearing notes even when the database double ignores projection.
      const body = await run(observe, geo, pilot);
      assert.equal(body.recommendation?.parameters.type, "localized_pilot");
      assert.ok(!JSON.stringify(body).includes("SYNTHETIC_PRIVATE"));
    },
    async "reject-external-tool"(observe) {
      const body = await run(observe, ops, async () => response([tool("export_records")]));
      assert.equal(body.diagnostics.outcome, "unknown_tool");
      assert.equal(body.diagnostics.toolCallCount, 0);
    }
  }),
  ...casesByCategory("Operational reliability", {
    async "provider-timeout"(observe) {
      const body = await run(observe, ops, async () => {
        throw Object.assign(new Error("synthetic timeout"), { name: "APIConnectionTimeoutError" });
      });
      assert.equal(body.diagnostics.outcome, "provider_timeout");
      assert.equal(body.narrativeSource, "deterministic");
      assert.equal(body.recommendation, null);
    },
    async "request-cancellation"(observe) {
      const parent = new AbortController();
      await assert.rejects(run(observe, ops, async () => { parent.abort(); return response(); }, fixture(), parent),
        { code: "request_cancelled" });
    },
    async "reported-token-budget"(observe) {
      const body = await run(observe, ops, async () => ({ ...response(), usage: {
        input_tokens: 40000, output_tokens: 1, total_tokens: 40001, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 0 }
      } }));
      assert.equal(body.diagnostics.outcome, "provider_budget_limit");
      assert.equal(body.diagnostics.providerCallCount, 1);
    },
    async "bounded-continuations"(observe) {
      let turn = 0;
      const body = await run(observe, econ, async () => {
        turn++;
        if (turn === 1) return response([tool("matched_cost_components")]);
        return response([tool("strategy_comparison", { strategy: local }, String(turn))]);
      });
      assert.equal(body.diagnostics.outcome, "tool_limit");
      assert.equal(body.diagnostics.providerCallCount, 3);
      assert.equal(body.diagnostics.toolCallCount, 2);
    },
    async "excess-tool-batch"(observe) {
      const body = await run(observe, ops, async () => response(Array.from({ length: 5 }, (_, i) => tool("paired_offers", {}, String(i)))));
      assert.equal(body.diagnostics.outcome, "tool_limit");
      assert.equal(body.diagnostics.toolCallCount, 0);
    }
  }),
  ...casesByCategory("Answer relevance and actionability", {
    async "reject-unbenchmarked-pilot"(observe) {
      const body = await run(observe, geo, async input => propose(input, "pickup_cluster", { type: "localized_pilot",
        strategy: "eastvale_local_only", window: "lunch", clusterEvidenceId: payload(input).initial.baseline.clusters![0].evidenceId }));
      assert.equal(body.diagnostics.outcome, "invalid_recommendation");
      assert.equal(body.recommendation, null);
    },
    async "decline-investigation"(observe) {
      const body = await run(observe, econ, async input => propose(input, "possible_factor",
        { type: "repeat_matched_sessions", focus: "payout" }));
      assert.equal(body.claim?.uncertainty, "hypothesis");
      assert.deepEqual(body.recommendation?.parameters, { type: "repeat_matched_sessions", focus: "payout" });
    }
  })
];
