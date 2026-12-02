// Manual, single-case review. Excluded from every automated test/evaluation entry point.
import { createHash, randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import { createResponsesClient } from "../src/ai/provider.js";
import { createInsights } from "../src/ai/decision/insights.js";
import { scenarioSchema } from "../src/ai/decision/scope.js";
import { insightResponseSchema } from "../src/ai/decision/insightResponse.js";
import { fixture, now, syntheticDb } from "./fixtures.mjs";

const [flag, question, variant] = process.argv.slice(2);
if (flag !== "--approved-live" || !["normal", "changed", "incomplete"].includes(variant)) {
  throw new Error("Expected --approved-live <questionId> normal|changed|incomplete with separate live evaluation approval.");
}
const scenario = scenarioSchema.parse(question);
const model = process.env.OPENAI_MODEL;
if (!model) throw new Error("Set the approved model ID explicitly.");
const client = createResponsesClient(process.env.OPENAI_API_KEY, model);
if (!client) throw new Error("Approved model and credentials required.");

const changed = variant === "changed";
const rows = fixture({
  window: scenario === "platform_time_allocation" && changed ? "dinner" : "lunch",
  payout: scenario === "profitability_diagnosis" && changed ? 100 : 20,
  complete: scenario !== "profitability_diagnosis" || variant !== "incomplete",
  count: scenario === "platform_time_allocation" && variant === "incomplete" ? 0 : 3
});
if (scenario === "localized_delivery_strategy") {
  if (changed) Reflect.deleteProperty(rows.deliveries[2], "distanceMiles");
  if (variant === "incomplete") for (const row of rows.deliverySessions) Reflect.deleteProperty(row, "totalDrivenMiles");
}
let promptHash: string | undefined, reasoningEffort: string | null = null;
const review = createInsights({ create(request, signal) {
  promptHash = createHash("sha256").update(String(request.instructions)).digest("hex");
  reasoningEffort = request.reasoning?.effort ?? null;
  return client.create(request, signal);
} }, model, metadata => {
  console.log(JSON.stringify({ scenario, variant, clock: now, promptHash, reasoningEffort, ...metadata }));
});
const result = await review(syntheticDb(rows) as unknown as Db, read => read(), scenario, randomUUID(), now,
  new AbortController().signal);
const body = insightResponseSchema.parse(result.body);
console.log(JSON.stringify({ status: result.status, body }));
if (body.narrativeSource !== "ai") process.exitCode = 1;
