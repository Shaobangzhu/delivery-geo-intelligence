import { z } from "zod";
import { strategySchema } from "../../sessionModel.js";
import { windowSchema } from "./dayparts.js";
import { evidenceIdSchema } from "./evidence.js";
import { scenarioSchema } from "./scope.js";

export const insightRequestSchema = z.strictObject({ questionId: scenarioSchema });
export const insightsVersion = "dgi.insights.v1";
export const decisionStrategySchema = z.enum([...strategySchema.options, "unclassified"]);

const claimTypes = [
  "coverage_only", "recorded_offers", "completed_payout", "paired_offers",
  "observed_change", "possible_factor", "pickup_cluster", "session_daypart"
] as const;
const uncertaintySchema = z.enum(["recorded_observations", "hypothesis", "limited_coverage"]);
export const focusSchema = z.enum(["payout", "mileage", "time", "vehicle_cost", "strategy_mix"]);

const actionSchema = z.union([
  z.strictObject({ type: z.literal("balanced_platform_test"), window: windowSchema }),
  z.strictObject({ type: z.literal("record_platform_exposure"), window: windowSchema.nullable() }),
  z.strictObject({ type: z.literal("audit_session_coverage") }),
  z.strictObject({ type: z.literal("repeat_matched_sessions"), focus: focusSchema }),
  z.strictObject({ type: z.literal("collect_local_session_data") }),
  z.strictObject({ type: z.literal("localized_pilot"), clusterEvidenceId: evidenceIdSchema,
    strategy: decisionStrategySchema, window: windowSchema })
]);

export const insightSelectionSchema = z.strictObject({
  type: z.enum(claimTypes),
  insight: z.string().min(1).max(220),
  evidenceIds: z.array(evidenceIdSchema).min(1).max(4),
  uncertainty: uncertaintySchema,
  recommendation: actionSchema
});
export type InsightSelection = z.infer<typeof insightSelectionSchema>;
export type Claim = Omit<InsightSelection, "recommendation">;
export type Action = z.infer<typeof actionSchema>;
export type Focus = z.infer<typeof focusSchema>;

const jsonSchema = z.toJSONSchema(insightSelectionSchema);
delete jsonSchema.$schema;
export const insightFormat = { type: "json_schema", name: "dgi_insight", strict: true, schema: jsonSchema } as const;
