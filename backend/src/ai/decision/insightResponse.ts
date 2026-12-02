// Browser-safe validation for the AI-V1.2 response. Keep geometry limited to
// the public merchant projection and discard all fields outside the wire shape.
import { z } from "zod";
import { availabilitySchema, chartSchema, countSchema, evidenceIdSchema, version } from "./evidence.js";

const day = z.iso.date();
const instant = z.iso.datetime();
const interval = z.strictObject({ startDate: day, endDateExclusive: day, start: instant, endExclusive: instant });
const scope = {
  timeZone: z.literal("America/Los_Angeles"),
  category: z.literal("all"),
  recent: interval
};
const scenario = z.enum(["platform_time_allocation", "profitability_diagnosis", "localized_delivery_strategy"]);
const window = z.enum(["lunch", "dinner"]);
const strategy = z.enum(["wide_area_marathon", "home_based_multi_order", "eastvale_local_only", "other", "unclassified"]);
const money = z.number().finite();
const ids = z.array(evidenceIdSchema).min(1).max(12);
const text = z.string().min(1).max(1000);
const slot = z.strictObject({
  date: day, window, startLocal: z.enum(["11:00", "16:00"]), endLocal: z.enum(["12:30", "17:30"]),
  primaryPlatform: z.enum(["uber_eats", "doordash"])
});
const action = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("balanced_platform_test"), window }),
  z.strictObject({ type: z.literal("record_platform_exposure"), window: window.nullable() }),
  z.strictObject({ type: z.literal("audit_session_coverage") }),
  z.strictObject({ type: z.literal("repeat_matched_sessions"), focus: z.enum(["payout", "mileage", "time", "vehicle_cost", "strategy_mix"]) }),
  z.strictObject({ type: z.literal("collect_local_session_data") }),
  z.strictObject({ type: z.literal("localized_pilot"), clusterEvidenceId: evidenceIdSchema, strategy, window })
]);
const recommendation = z.strictObject({
  text, parameters: action, evidenceIds: ids, schedule: z.array(slot).length(10).optional(),
  guardrails: z.strictObject({ minimumPayoutPerSessionHour: money.positive(),
    maximumDrivenMilesPerSessionHourExclusive: money.positive() }).optional()
});
const cluster = z.strictObject({
  cellId: z.string().max(24).regex(/^grid:-?\d+:-?\d+$/),
  evidenceId: evidenceIdSchema,
  omittedMerchantCount: countSchema,
  merchants: z.array(z.strictObject({
    merchantId: z.string().regex(/^[0-9a-f]{24}$/),
    location: z.strictObject({
      type: z.literal("Point"),
      coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)])
    })
  })).min(1).max(25)
});
const pickupMap = z.strictObject({
  version: z.literal(version), clusters: z.array(cluster).max(12),
  // Older v1 responses can still show evidence without an authoritative map link.
  rankedAreas: z.array(z.strictObject({
    clusterEvidenceId: evidenceIdSchema, metricEvidenceId: evidenceIdSchema, number: z.int().min(1).max(12)
  })).max(12).optional()
});
const pointUnit = z.enum(["offers", "deliveries", "USD", "USD/delivery", "USD/hour", "USD/mile", "hours", "miles"]);
const evidenceReference = z.strictObject({
  evidenceId: evidenceIdSchema, label: text,
  metric: z.strictObject({
    evidenceId: evidenceIdSchema, value: money.nullable(), unit: pointUnit,
    sampleCount: countSchema, excludedCount: countSchema, availability: availabilitySchema
  }).optional()
});
const response = z.strictObject({
  version: z.literal("dgi.insights.v1"), evidenceVersion: z.literal(version), requestId: z.uuidv4(), questionId: scenario,
  dataAvailability: availabilitySchema,
  premiseStatus: z.enum(["verified_profit_decline", "premise_not_supported", "observed_changes_only", "insufficient_evidence"]).nullable(),
  narrativeSource: z.enum(["ai", "deterministic"]),
  insight: z.array(text).min(1).max(2),
  claim: z.strictObject({
    type: z.enum(["coverage_only", "recorded_offers", "completed_payout", "paired_offers", "observed_change", "possible_factor", "pickup_cluster", "session_daypart"]),
    uncertainty: z.enum(["recorded_observations", "hypothesis", "limited_coverage"]), evidenceIds: ids
  }).nullable(),
  recommendation: recommendation.nullable(), evidenceReferences: z.array(evidenceReference).max(100),
  diagram: z.strictObject({ chart: chartSchema, pickupMap: pickupMap.nullable() }),
  materialLimitations: z.array(text).max(20),
  diagnostics: z.strictObject({
    outcome: z.string().regex(/^[a-z_]{1,50}$/),
    providerCallCount: countSchema.max(3), toolCallCount: countSchema.max(4),
    failureStage: z.string().regex(/^[a-z_]{1,50}$/).optional(),
    providerFailureCategory: z.string().regex(/^[a-z_]{1,50}$/).optional()
  })
});
const operations = response.extend({
  questionId: z.literal("platform_time_allocation"), analysisScope: z.strictObject({ ...scope, targetWeek: interval })
});
const economics = response.extend({
  questionId: z.literal("profitability_diagnosis"), analysisScope: z.strictObject({ ...scope, previous: interval })
});
const geospatial = response.extend({
  questionId: z.literal("localized_delivery_strategy"), analysisScope: z.strictObject(scope)
});

const seriesUnits = {
  recorded_offers: "offers", completed_deliveries: "deliveries", recorded_payout: "USD",
  economic_profit: "USD", economic_profit_per_hour: "USD/hour",
  complete_session_payout: "USD", recorded_pickup_payout: "USD", payout_per_session_hour: "USD/hour",
  driven_miles: "miles", payout_per_recorded_mile: "USD/mile"
} as const;
const operationalKeys = ["recorded_offers", "completed_deliveries", "recorded_payout"];
const economicKeys = ["recorded_payout", "economic_profit", "economic_profit_per_hour", "complete_session_payout",
  "recorded_pickup_payout", "payout_per_session_hour", "driven_miles"];
const dayOffset = (date: string, offset: number) => new Date(Date.parse(date) + offset * 86_400_000).toISOString().slice(0, 10);
const localDateTime = new Intl.DateTimeFormat("sv-SE", { timeZone: scope.timeZone.value, dateStyle: "short", timeStyle: "medium" });
function validInterval(value: z.infer<typeof interval>, days: number) {
  return dayOffset(value.startDate, days) === value.endDateExclusive
    && localDateTime.format(new Date(value.start)) === `${value.startDate} 00:00:00`
    && localDateTime.format(new Date(value.endExclusive)) === `${value.endDateExclusive} 00:00:00`;
}
function validSchedule(schedule: z.infer<typeof slot>[], startDate: string) {
  return schedule.every((row, index) => {
    const dinner = index % 2 === 1;
    const weekday = Math.floor(index / 2);
    return row.date === dayOffset(startDate, weekday) && row.window === (dinner ? "dinner" : "lunch")
      && row.startLocal === (dinner ? "16:00" : "11:00") && row.endLocal === (dinner ? "17:30" : "12:30");
  }) && schedule.filter((row) => row.primaryPlatform === "uber_eats").length === 5
    && schedule.every((row, index) => index % 2 === 0 || row.primaryPlatform !== schedule[index - 1].primaryPlatform);
}
function validResponse(result: InsightResponse) {
  const { analysisScope, recommendation: rec, questionId, diagram, evidenceReferences, diagnostics } = result;
  const isAi = result.narrativeSource === "ai";
  if (isAi ? !rec || !result.claim || diagnostics.outcome !== "success" || !diagnostics.providerCallCount
    || diagnostics.failureStage || diagnostics.providerFailureCategory || result.insight.length !== 2
    : rec || result.claim || diagnostics.outcome === "success" || result.insight.length !== 1) return false;
  if (!validInterval(analysisScope.recent, 28)) return false;

  const references = new Map(evidenceReferences.map((ref) => [ref.evidenceId, ref.metric]));
  // Snapshot evidence has its own UUID namespace. The request UUID is for
  // tracing and is intentionally different on the production route.
  const evidencePrefix = evidenceReferences[0]?.evidenceId.split(":")[0] + ":e";
  if (references.size !== evidenceReferences.length || evidenceReferences.some(({ evidenceId, metric }) =>
    !evidenceId.startsWith(evidencePrefix) || (metric &&
      (metric.evidenceId !== evidenceId || (metric.value === null) !== (metric.availability === "unavailable"))))) return false;
  if ([...(rec?.evidenceIds ?? []), ...(result.claim?.evidenceIds ?? [])].some((id) => !references.has(id))) return false;

  const evidenceFailed = diagnostics.outcome === "evidence_unavailable" || diagnostics.outcome === "evidence_timeout";
  const ops = questionId === "platform_time_allocation";
  const econ = questionId === "profitability_diagnosis";
  const keys = evidenceFailed ? [] : ops ? operationalKeys : econ ? economicKeys : ["payout_per_recorded_mile"];
  const series = diagram.chart.series;
  if (series.length !== keys.length || !keys.every((key) => series.some((row) => row.key === key))) return false;
  if (series.some(({ key, points }) => (ops ? points.length !== 4 : econ ? points.length !== 2 : points.length > 12)
    || new Set(points.map(({ evidenceId }) => evidenceId)).size !== points.length
    || points.some(({ evidenceId, value, unit }) => {
      const metric = references.get(evidenceId);
      return metric?.value !== value || metric.unit !== unit || unit !== seriesUnits[key as keyof typeof seriesUnits];
    }))) return false;

  if (ops) {
    const { targetWeek, recent } = result.analysisScope;
    const nextMonday = 7 - (new Date(recent.endDateExclusive).getUTCDay() + 6) % 7;
    if (!validInterval(targetWeek, 5) || targetWeek.startDate !== dayOffset(recent.endDateExclusive, nextMonday)) return false;
  }
  if (econ && (!validInterval(result.analysisScope.previous, 28) ||
    result.analysisScope.previous.endDateExclusive !== analysisScope.recent.startDate)) return false;
  if ((econ && !evidenceFailed) !== (result.premiseStatus !== null)) return false;
  if (evidenceFailed && (isAi || result.dataAvailability !== "unavailable" || references.size)) return false;

  const clusters = diagram.pickupMap?.clusters;
  if ((!ops && !econ && !evidenceFailed) !== Boolean(clusters)) return false;
  if (clusters && (new Set(clusters.map((row) => row.cellId)).size !== clusters.length
    || new Set(clusters.map((row) => row.evidenceId)).size !== clusters.length
    || clusters.some(({ evidenceId }) => !evidenceId.startsWith(evidencePrefix))
    || (series[0]?.points.length ?? 0) > clusters.length)) return false;

  const rankedAreas = diagram.pickupMap?.rankedAreas;
  if (rankedAreas && clusters) {
    const clusterIds = new Set(clusters.map(({ evidenceId }) => evidenceId));
    const pointIds = new Set(series[0].points.map(({ evidenceId }) => evidenceId));
    if (rankedAreas.length !== pointIds.size
      || new Set(rankedAreas.map(({ number }) => number)).size !== rankedAreas.length
      || new Set(rankedAreas.map(({ clusterEvidenceId }) => clusterEvidenceId)).size !== rankedAreas.length
      || new Set(rankedAreas.map(({ metricEvidenceId }) => metricEvidenceId)).size !== rankedAreas.length
      || [...pointIds].some((id) => clusterIds.has(id))
      || rankedAreas.some(({ clusterEvidenceId, metricEvidenceId, number }) => {
        const metric = references.get(metricEvidenceId);
        return number > rankedAreas.length || !clusterIds.has(clusterEvidenceId) || !pointIds.has(metricEvidenceId)
          || !metric || metric.value === null || metric.value < 0 || metric.sampleCount < 3;
      })) return false;
  }

  if (!rec) return true;
  const { parameters, schedule, guardrails } = rec;
  if (Boolean(schedule) !== (parameters.type === "balanced_platform_test")
    || Boolean(guardrails) !== (parameters.type === "localized_pilot")) return false;
  if (parameters.type === "balanced_platform_test") return ops && validSchedule(schedule!, result.analysisScope.targetWeek.startDate);
  if (parameters.type === "record_platform_exposure") return ops;
  if (parameters.type === "audit_session_coverage" || parameters.type === "repeat_matched_sessions") return econ;
  if (parameters.type === "collect_local_session_data") return Boolean(clusters);
  const recommendedArea = rankedAreas?.find(({ clusterEvidenceId }) => clusterEvidenceId === parameters.clusterEvidenceId);
  return Boolean(clusters?.some((row) => row.evidenceId === parameters.clusterEvidenceId
    && rec.evidenceIds.includes(row.evidenceId)))
    && (!rankedAreas || Boolean(recommendedArea && rec.evidenceIds.includes(recommendedArea.metricEvidenceId)));
}

export const insightResponseSchema = z.discriminatedUnion("questionId", [operations, economics, geospatial]).refine(validResponse);
export type InsightResponse = z.infer<typeof operations> | z.infer<typeof economics> | z.infer<typeof geospatial>;
export type InsightScenario = z.infer<typeof scenario>;
export type InsightInterval = z.infer<typeof interval>;
export type InsightPickupMap = z.infer<typeof pickupMap>;
