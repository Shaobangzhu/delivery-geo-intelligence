import type { InsightResponse, InsightScenario } from "../../../backend/src/ai/decision/insightResponse";

export type { InsightInterval, InsightPickupMap, InsightResponse, InsightScenario } from "../../../backend/src/ai/decision/insightResponse";

export class InsightRequestError extends Error {
  constructor(public readonly requestId?: string, public readonly scope?: InsightResponse["analysisScope"]) {
    super("Decision insight is unavailable. Try again.");
  }
}

function safeRequestId(value: unknown) {
  if (value && typeof value === "object" && "requestId" in value && typeof value.requestId === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId)) return value.requestId;
}

function withoutPickupLinks(payload: unknown) {
  if (!payload || typeof payload !== "object" || !("questionId" in payload)
    || payload.questionId !== "localized_delivery_strategy" || !("diagram" in payload)) return payload;
  const { diagram } = payload;
  if (!diagram || typeof diagram !== "object" || !("pickupMap" in diagram)) return payload;
  const { pickupMap } = diagram;
  if (!pickupMap || typeof pickupMap !== "object" || !("rankedAreas" in pickupMap)) return payload;
  const { rankedAreas: _discarded, ...unlinkedMap } = pickupMap;
  return { ...payload, diagram: { ...diagram, pickupMap: unlinkedMap } };
}

export async function generateInsight(questionId: InsightScenario, signal: AbortSignal): Promise<InsightResponse> {
  const response = await fetch("/api/ai/insights", { method: "POST", signal,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ questionId }) });
  const payload: unknown = await response.json();
  const { insightResponseSchema } = await import("../../../backend/src/ai/decision/insightResponse");
  let parsed = insightResponseSchema.safeParse(payload);
  // A malformed link projection can be discarded while the same strict schema still validates the evidence.
  if (!parsed.success && questionId === "localized_delivery_strategy") {
    const unlinked = withoutPickupLinks(payload);
    if (unlinked !== payload) parsed = insightResponseSchema.safeParse(unlinked);
  }
  const result = parsed.success && parsed.data.questionId === questionId ? parsed.data : null;
  if (!response.ok || !result || result.diagram.chart.series.length === 0) {
    throw new InsightRequestError(safeRequestId(payload), !response.ok ? result?.analysisScope : undefined);
  }
  return result;
}
