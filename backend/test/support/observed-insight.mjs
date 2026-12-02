import { randomUUID } from "node:crypto";
import { fixture, syntheticDb, now } from "../../evals/fixtures.mjs";
import { createInsights } from "../../dist/ai/decision/insights.js";

export function observedInsight(client, observe, { timeout, coordinate = read => read() } = {}) {
  return createInsights(client, "synthetic", observe, timeout)(
    syntheticDb(fixture()), coordinate, "platform_time_allocation", randomUUID(), now, new AbortController().signal);
}
