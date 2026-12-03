import { randomUUID } from "node:crypto";
import type { Db, Filter } from "mongodb";
import { z } from "zod";
import type { DeliveryDocument, MerchantDocument } from "../../model.js";
import { recordedSessionFilter, type DeliverySessionDocument, type VehicleProfileDocument } from "../../sessionModel.js";
import { AnalystError, type ReadCoordinator } from "../types.js";
import { buildEconomicEvidence, buildEconomicStrategyEvidence, buildGeographicStrategyEvidence } from "./economics.js";
import { createEvidenceIds } from "./evidence.js";
import { buildGeographicEvidence, clusterMinimumSchema, type MerchantMap } from "./geospatial.js";
import { selectSessions } from "./observations.js";
import { buildOperationalEvidence } from "./operational.js";
import { contains, resolveDecisionScopes, scenarioCatalog, scenarioSchema, type Scenario } from "./scope.js";

const maxRecords = 10_000;
const noArguments = z.strictObject({});
const captureOptionsSchema = z.strictObject({
  minimumClusterObservations: clusterMinimumSchema.default(3)
});

function checkCancellation(signal?: AbortSignal) {
  if (signal?.aborted) throw new AnalystError("timeout_or_cancelled", 503);
}
function bounded<T>(records: T[]) {
  if (records.length > maxRecords) throw new AnalystError("decision_evidence_limit", 503);
  return records;
}

async function readObservations(db: Db, scenario: Scenario, scopes: ReturnType<typeof resolveDecisionScopes>, signal?: AbortSignal) {
  const scope = scopes[scenario];
  const start = new Date(scope.recent.start);
  const earliest = scenario === "profitability_diagnosis" ? new Date(scopes.profitability_diagnosis.previous.start) : start;
  const end = new Date(scope.recent.endExclusive);
  const sessions = bounded(await db.collection<DeliverySessionDocument>("deliverySessions").find(
    { ...recordedSessionFilter, startedAt: { $lt: end }, $or: [{ endedAt: { $gt: earliest } }, { startedAt: { $gte: earliest } }] },
    { signal, projection: { startedAt: 1, endedAt: 1, strategy: 1, totalDrivenMiles: 1, associationIntegrity: 1,
      "tripsOfferedByPlatform.uber_eats": 1, "tripsOfferedByPlatform.doordash": 1 } }
  ).sort({ _id: 1 }).limit(maxRecords + 1).toArray());
  checkCancellation(signal);

  // Include every linked pickup for candidate whole sessions, including bad
  // links outside the period, so completeness can't arise from a truncated join.
  const candidates = sessions.filter((session) => session.startedAt >= earliest && session.endedAt <= end && session.endedAt > session.startedAt);
  const pickupRange: Filter<DeliveryDocument> = { pickedUpAt: { $gte: earliest, $lt: end } };
  const linked: Filter<DeliveryDocument> = { sessionId: { $in: candidates.map((session) => session._id) } };
  const deliveries = bounded(await db.collection<DeliveryDocument>("deliveries").find(
    scenario === "platform_time_allocation" ? linked : { $or: [pickupRange, linked] },
    { signal, projection: { _id: 0, merchantId: 1, pickedUpAt: 1, sessionId: 1, payout: 1, distanceMiles: 1, platform: 1 } }
  ).sort({ _id: 1 }).limit(maxRecords + 1).toArray());
  checkCancellation(signal);
  const merchantIds = new Map(scenario === "localized_delivery_strategy" ? deliveries
    .filter((row) => contains(row.pickedUpAt, scope.recent))
    .map((row) => [row.merchantId.toHexString(), row.merchantId]) : []);
  const merchants = merchantIds.size ? bounded(await db.collection<MerchantDocument>("merchants").find(
    { _id: { $in: [...merchantIds.values()] } }, { signal, projection: { "location.type": 1, "location.coordinates": 1 } }
  ).limit(maxRecords + 1).toArray()) : [];
  checkCancellation(signal);
  const profile = scenario === "platform_time_allocation" ? null : await db.collection<VehicleProfileDocument>("vehicleEconomics").findOne(
    { _id: "primary" }, { signal, projection: { _id: 0, vehicleName: 1, energyCashCostPerMile: 1, tireReplacementSetCost: 1,
      expectedTireSetLifeMiles: 1, marginalDepreciationCostPerMile: 1 } });
  return { sessions, deliveries, merchants, profile };
}

type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;
function freeze<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}

function snapshot<S extends Scenario, Baseline, Optional, MapData extends MerchantMap | null>(scenario: S,
  baseline: Baseline, optional: Optional, browserMap: MapData) {
  const evidence = freeze(optional);
  return Object.freeze({
    scenario,
    provider: Object.freeze({
      baseline: freeze(baseline),
      readOptionalEvidence(name: string, args: unknown = {}, signal?: AbortSignal) {
        checkCancellation(signal);
        if (name !== scenarioCatalog[scenario].optionalTool) throw new AnalystError("unknown_tool");
        if (!noArguments.safeParse(args).success) throw new AnalystError("invalid_tool_arguments");
        return evidence;
      }
    }),
    browserMap: freeze(browserMap)
  });
}

/** Capture once under DGI's read coordinator, then calculate and serve from memory. */
export async function captureDecisionEvidence(db: Db, coordinate: ReadCoordinator, scenario: Scenario,
  now = new Date(), signal?: AbortSignal, options: z.input<typeof captureOptionsSchema> = {}) {
  checkCancellation(signal);
  const validated = scenarioSchema.safeParse(scenario);
  if (!validated.success) throw new AnalystError("invalid_tool_arguments");
  const { minimumClusterObservations } = captureOptionsSchema.parse(options);
  const scopes = resolveDecisionScopes(now);
  const { sessions, deliveries, merchants, profile } = await coordinate(() => {
    checkCancellation(signal);
    return readObservations(db, scenario, scopes, signal).catch((error: unknown) => {
      checkCancellation(signal);
      throw error;
    });
  });
  checkCancellation(signal);
  const current = selectSessions(sessions, deliveries, scopes[scenario].recent);
  const ids = createEvidenceIds(randomUUID());
  if (scenario === "platform_time_allocation") {
    const { baseline, optional } = buildOperationalEvidence(scopes[scenario], current, ids);
    return snapshot(scenario, baseline, optional, null);
  }
  if (scenario === "profitability_diagnosis") {
    const scope = scopes[scenario];
    const previous = selectSessions(sessions, deliveries, scope.previous);
    const baseline = buildEconomicEvidence(scope, current, previous, deliveries, profile, ids);
    return snapshot(scenario, baseline, buildEconomicStrategyEvidence(scope, current, previous, profile, ids), null);
  }
  const scope = scopes[scenario];
  const { baseline, browserMap } = buildGeographicEvidence(scope, deliveries, merchants, minimumClusterObservations, ids);
  return snapshot(scenario, baseline, buildGeographicStrategyEvidence(scope, current, profile, ids), browserMap);
}
