import { ObjectId, type Db } from "mongodb";
import { z } from "zod";
import { objectIdSchema, type EarningsAdjustmentDocument } from "./model.js";
import { provenanceConfidenceSchema, provenanceReferenceSchema } from "./sessionModel.js";

const nonnegative = z.number().finite().nonnegative();
const seconds = nonnegative.int();
const money = nonnegative.max(Number.MAX_SAFE_INTEGER / 100);
const estimateSchema = z.strictObject({
  kind: z.enum(["estimated", "hypothetical"]),
  value: nonnegative,
  bounds: z.strictObject({ low: nonnegative, high: nonnegative }).optional(),
  method: z.string().trim().min(1).max(240),
  confidence: provenanceConfidenceSchema.optional()
}).refine(({ value, bounds }) => !bounds || bounds.low <= value && value <= bounds.high,
  { path: ["bounds"], message: "Estimate bounds must contain the estimate" });
const secondsEstimateSchema = estimateSchema.safeExtend({ value: seconds, bounds: z.strictObject({ low: seconds, high: seconds }).optional() });
const moneyEstimateSchema = estimateSchema.safeExtend({ value: money, bounds: z.strictObject({ low: money, high: money }).optional() });

export const historicalSettlementScenarioSchema = z.strictObject({
  paymentId: objectIdSchema.transform((id) => new ObjectId(id)),
  runId: provenanceReferenceSchema,
  scenarioId: provenanceReferenceSchema,
  coverageStartDate: z.iso.date(),
  coverageEndDateExclusive: z.iso.date(),
  coverageScope: z.enum(["full_period", "partial_period"]),
  coverageAssumptions: z.string().trim().min(1).max(2000),
  methodVersion: provenanceReferenceSchema,
  confidence: provenanceConfidenceSchema,
  limitations: z.string().trim().min(1).max(2000),
  fields: z.strictObject({
    estimatedEngagedSeconds: secondsEstimateSchema.optional(),
    estimatedEngagedMiles: estimateSchema.optional(),
    estimatedEligibleEarningsExcludingTips: moneyEstimateSchema.optional(),
    modeledGuaranteeBenchmark: moneyEstimateSchema.optional(),
    reconciliationImpliedGuarantee: moneyEstimateSchema.optional()
  }).refine((fields) => Object.values(fields).some((field) => field !== undefined), "At least one estimate is required")
}).refine((row) => row.coverageStartDate < row.coverageEndDateExclusive,
  { path: ["coverageEndDateExclusive"], message: "Coverage end must be after the start" });

export type HistoricalSettlementScenario = z.infer<typeof historicalSettlementScenarioSchema>;
export function historicalSettlementScenarios(db: Db) {
  return db.collection<HistoricalSettlementScenario>("historicalSettlementScenarios");
}

// Controlled maintenance only. Run with application writers stopped and indexes ensured.
export async function insertHistoricalSettlementScenario(db: Db, input: unknown) {
  const scenario = historicalSettlementScenarioSchema.parse(input);
  const payment = await db.collection<EarningsAdjustmentDocument>("earningsAdjustments")
    .findOne({ _id: scenario.paymentId, type: "prop22_guarantee" }, { projection: { _id: 1 } });
  if (!payment) throw new Error("Historical settlement scenario requires an existing Prop 22 payment");
  return historicalSettlementScenarios(db).insertOne(scenario);
}
