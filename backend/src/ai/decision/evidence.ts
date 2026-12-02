import { z } from "zod";

export const version = "dgi.decision.v1";
export const evidenceIdSchema = z.templateLiteral([z.uuid(), ":e", z.string().regex(/^[1-9][0-9]*$/)]);
export const countSchema = z.int().nonnegative();
export const availabilitySchema = z.enum(["available", "partial", "unavailable"]);

const limitation = {
  sample: "Recorded observations represent personal activity and cannot establish market demand or causal effects.",
  offers: "Offer counts are manually recorded. Missing counts are unknown. Paired counts establish co-observation only.",
  exposure: "Platform-specific exposure is unavailable. Elapsed session time cannot establish platform online time, offer rates or acceptance rates.",
  operationalLinks: "Completed deliveries use explicit links and pickups inside eligible sessions. Mixed sessions can contribute directly attributed deliveries. Empty sessions have unknown revenue.",
  crossover: "The schedule assigns a primary platform with five windows each. With five weekdays, each time window splits three to two. Keep the operating protocol fixed and record actual platform exposure, offers, completions, payouts, and deviations.",
  sessionScope: "Whole sessions use explicit links and summed elapsed session hours. Boundary crossings, pending associations and sessions with pickups outside their interval are excluded from economic comparisons.",
  profit: "Pre-tax modeled profit uses the current vehicle profile in both periods. It covers energy, tire wear and marginal depreciation. Unallocated Prop 22 and tax deductions are excluded.",
  comparison: "Changes describe matched eligibility within each period. Premise verification requires complete recorded session coverage in both periods and uses total recorded payout and economic profit per session hour. Unrecorded work remains unknown.",
  precision: "Recorded currency is summed and compared in exact decimal units at its stored precision. Modeled costs retain their existing cent precision. Hourly changes compare exact monetary totals against elapsed milliseconds before conversion to numeric evidence.",
  fallback: "When full profit coverage is unavailable, complete-payout session rates, known pickup payouts and recorded session mileage are alternative evidence. Percentage change requires a positive baseline and a nonnegative recent value.",
  pickup: "Grid cells represent public merchant pickups. Recorded delivery distance differs from total session driving. Session mileage and costs are not assigned to cells.",
  heuristic: "The minimum eligible sample is an engineering heuristic. It does not establish statistical significance.",
  strategyDayparts: "Weekday lunch and dinner comparisons use the same whole-session cohort for linked payout, elapsed time and recorded total session mileage. These observations describe recorded strategy performance and cannot establish causal effects or geographic cost or mileage attribution."
} as const;

export function limitations<const Keys extends (keyof typeof limitation)[]>(...keys: Keys) {
  const values = keys.map((key) => limitation[key]);
  return { values, schema: z.array(z.enum(values)) };
}

const metricUnits = ["offers", "deliveries", "USD", "USD/delivery", "USD/hour", "USD/mile", "hours", "miles"] as const;
type Unit = typeof metricUnits[number];

export function metricSchema<const U extends Unit>(unit: U) {
  return z.strictObject({
    evidenceId: evidenceIdSchema,
    value: z.number().finite().nullable(),
    unit: z.literal(unit),
    sampleCount: countSchema,
    excludedCount: countSchema,
    availability: availabilitySchema
  });
}

const chartPointSchema = z.strictObject({
  evidenceId: evidenceIdSchema,
  value: z.number().finite().nullable(),
  unit: z.enum(metricUnits)
});

export const chartSchema = z.strictObject({ series: z.array(z.strictObject({
  key: z.enum(["recorded_offers", "completed_deliveries", "paired_offers", "recorded_payout", "economic_profit", "economic_profit_per_hour", "complete_session_payout", "recorded_pickup_payout", "payout_per_session_hour", "driven_miles", "payout_per_recorded_mile", "strategy_profit_per_hour", "strategy_daypart_payout_per_hour"]),
  points: z.array(chartPointSchema)
})) });

export type Chart = z.infer<typeof chartSchema>;
type ChartMetric = Pick<z.infer<typeof chartPointSchema>, "evidenceId" | "value" | "unit">;
export function series(key: Chart["series"][number]["key"], metrics: ChartMetric[]) {
  return { key, points: metrics.map(({ evidenceId, value, unit }) => ({ evidenceId, value, unit })) };
}

export function availability(value: number | null, excludes: number): z.infer<typeof availabilitySchema> {
  return value === null ? "unavailable" : excludes > 0 ? "partial" : "available";
}

export function createEvidenceIds(requestId: string) {
  let next = 0;
  const id = () => `${requestId}:e${++next}` as const;
  function metric<const U extends Unit>(unit: U, value: number | null, sampleCount: number, totalCount: number) {
    const excludedCount = totalCount - sampleCount;
    return { evidenceId: id(), value, unit, sampleCount, excludedCount, availability: availability(value, excludedCount) };
  }
  return { id, metric };
}
export type EvidenceIds = ReturnType<typeof createEvidenceIds>;

export const nonnegative = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
export const finite = (value: number): number | null => Number.isFinite(value) ? value : null;
export const money = (value: number) => Math.abs(value) <= Number.MAX_SAFE_INTEGER / 100 ? value : null;
export function sum(values: number[]) {
  return values.length ? finite(values.reduce((total, value) => total + value, 0)) : null;
}
export function sumMoney(values: number[]) {
  const total = sum(values);
  return total === null ? null : money(total);
}
export function ratio(numerator: number | null, denominator: number | null) {
  return numerator !== null && denominator !== null && denominator > 0 ? finite(numerator / denominator) : null;
}
