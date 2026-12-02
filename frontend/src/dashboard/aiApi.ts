import type { InsightPickupMap, InsightResponse, InsightScenario } from "../../../backend/src/ai/decision/insightResponse";

export type { InsightInterval, InsightPickupMap, InsightResponse, InsightScenario } from "../../../backend/src/ai/decision/insightResponse";
export type InsightOverlay = { map: InsightPickupMap; focusCellId?: string };

export class InsightRequestError extends Error {
  constructor(public readonly requestId?: string, public readonly scope?: InsightResponse["analysisScope"]) {
    super("Decision insight is unavailable. Try again.");
  }
}

function safeRequestId(value: unknown) {
  if (value && typeof value === "object" && "requestId" in value && typeof value.requestId === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId)) return value.requestId;
}

export async function generateInsight(questionId: InsightScenario, signal: AbortSignal): Promise<InsightResponse> {
  const response = await fetch("/api/ai/insights", { method: "POST", signal,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ questionId }) });
  const payload: unknown = await response.json();
  const { insightResponseSchema } = await import("../../../backend/src/ai/decision/insightResponse");
  const parsed = insightResponseSchema.safeParse(payload);
  const result = parsed.success && parsed.data.questionId === questionId ? parsed.data : null;
  if (!response.ok || !result || result.diagram.chart.series.length === 0) {
    throw new InsightRequestError(safeRequestId(payload), !response.ok ? result?.analysisScope : undefined);
  }
  return result;
}
