import { z } from "zod";
import { pointSchema } from "../../model.js";
import { availability, availabilitySchema, chartSchema, countSchema, evidenceIdSchema, limitations, metricSchema, nonnegative, ratio, series, sum, sumMoney, version, type EvidenceIds } from "./evidence.js";
import type { DeliveryObservation, MerchantObservation } from "./observations.js";
import { contains, geographicScopeSchema } from "./scope.js";

const gridDegrees = 0.02;
const cellsPerDegree = 50;
const maximumClusters = 12;
const maximumReferencesPerCluster = 25;
export const clusterMinimumSchema = z.int().min(3);
const geographicLimitations = limitations("sample", "pickup", "heuristic");
export const geographicEvidenceSchema = z.strictObject({
  version: z.literal(version),
  kind: z.literal("baseline"),
  scenario: z.literal("localized_delivery_strategy"),
  scope: geographicScopeSchema,
  evidenceId: evidenceIdSchema,
  availability: availabilitySchema,
  limitations: geographicLimitations.schema,
  chart: chartSchema,
  gridDegrees: z.literal(gridDegrees),
  minimumEligibleObservations: clusterMinimumSchema,
  coverage: z.strictObject({
    recordedPickupCount: countSchema,
    mappedPickupCount: countSchema,
    missingMerchantCoordinatesCount: countSchema,
    invalidMerchantCoordinatesCount: countSchema,
    eligibleObservationCount: countSchema,
    excludedObservationCount: countSchema,
    totalClusterCount: countSchema,
    comparableClusterCount: countSchema,
    omittedClusterCount: countSchema
  }),
  clusters: z.array(z.strictObject({
    evidenceId: evidenceIdSchema,
    recordedPickups: metricSchema("deliveries"),
    eligiblePayout: metricSchema("USD"),
    eligibleRecordedDistance: metricSchema("miles"),
    payoutPerRecordedMile: metricSchema("USD/mile"),
    eligibleForComparison: z.boolean()
  })).max(maximumClusters)
});

export const merchantMapSchema = z.strictObject({
  version: z.literal(version),
  clusters: z.array(z.strictObject({
    cellId: z.string().regex(/^grid:-?\d+:-?\d+$/),
    evidenceId: evidenceIdSchema,
    omittedMerchantCount: countSchema,
    merchants: z.array(z.strictObject({ merchantId: z.string().regex(/^[0-9a-f]{24}$/), location: pointSchema }))
      .max(maximumReferencesPerCluster)
  })).max(maximumClusters)
});
export type MerchantMap = z.infer<typeof merchantMapSchema>;

function gridIndex(coordinate: number, maximum: number) {
  let index = Math.floor(coordinate * cellsPerDegree);
  // Correct floating point rounding at exact decimal cell boundaries.
  if (coordinate >= (index + 1) / cellsPerDegree) index++;
  if (coordinate < index / cellsPerDegree) index--;
  return Math.min(index, maximum * cellsPerDegree - 1);
}
const compareIds = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
type Point = z.infer<typeof pointSchema>;
interface Cluster {
  cellId: string;
  pickups: number;
  payout: number[];
  miles: number[];
  merchants: Map<string, Point>;
}

export function buildGeographicEvidence(scope: z.infer<typeof geographicScopeSchema>, deliveries: DeliveryObservation[],
  merchants: MerchantObservation[], minimumEligibleObservations: number, ids: EvidenceIds) {
  const byMerchant = new Map(merchants.map(({ _id, location }) => [_id.toHexString(), location]));
  const byCell = new Map<string, Cluster>();
  const pickups = deliveries.filter(({ pickedUpAt }) => contains(pickedUpAt, scope.recent));
  let missingMerchantCoordinatesCount = 0;
  let invalidMerchantCoordinatesCount = 0;
  for (const pickup of pickups) {
    const merchantId = pickup.merchantId.toHexString();
    const location = byMerchant.get(merchantId);
    if (location == null) {
      missingMerchantCoordinatesCount++;
      continue;
    }
    const point = pointSchema.safeParse(location);
    if (!point.success) {
      invalidMerchantCoordinatesCount++;
      continue;
    }
    const [longitude, latitude] = point.data.coordinates;
    const cellId = `grid:${gridIndex(longitude, 180)}:${gridIndex(latitude, 90)}`;
    const cell = byCell.get(cellId) ?? { cellId, pickups: 0, payout: [], miles: [], merchants: new Map<string, Point>() };
    cell.pickups++;
    cell.merchants.set(merchantId, point.data);
    if (nonnegative(pickup.payout) && nonnegative(pickup.distanceMiles) && pickup.distanceMiles > 0) {
      cell.payout.push(pickup.payout);
      cell.miles.push(pickup.distanceMiles);
    }
    byCell.set(cellId, cell);
  }
  const clusters = [...byCell.values()].map((cell) => {
    const payout = sumMoney(cell.payout.sort((a, b) => a - b));
    const distance = sum(cell.miles.sort((a, b) => a - b));
    const rate = ratio(payout, distance);
    return { ...cell, payout, distance, rate, eligibleCount: cell.miles.length,
      comparable: rate !== null && cell.miles.length >= minimumEligibleObservations };
  }).sort((a, b) => Number(b.comparable) - Number(a.comparable)
    || (a.comparable && b.comparable ? b.rate! - a.rate! : 0)
    || b.eligibleCount - a.eligibleCount || b.pickups - a.pickups || compareIds(a.cellId, b.cellId));
  const selected = clusters.slice(0, maximumClusters).map((row) => {
    const evidenceId = ids.id();
    const merchantReferences = [...row.merchants.entries()].sort(([a], [b]) => compareIds(a, b));
    return {
      facts: {
        evidenceId,
        recordedPickups: ids.metric("deliveries", row.pickups, row.pickups, row.pickups),
        eligiblePayout: ids.metric("USD", row.payout, row.eligibleCount, row.pickups),
        eligibleRecordedDistance: ids.metric("miles", row.distance, row.eligibleCount, row.pickups),
        payoutPerRecordedMile: ids.metric("USD/mile", row.rate, row.eligibleCount, row.pickups),
        eligibleForComparison: row.comparable
      },
      map: {
        cellId: row.cellId, evidenceId,
        omittedMerchantCount: Math.max(0, merchantReferences.length - maximumReferencesPerCluster),
        merchants: merchantReferences.slice(0, maximumReferencesPerCluster).map(([merchantId, location]) => ({ merchantId, location }))
      }
    };
  });
  const mappedPickupCount = clusters.reduce((count, row) => count + row.pickups, 0);
  const eligibleObservationCount = clusters.reduce((count, row) => count + row.eligibleCount, 0);
  const comparableClusterCount = clusters.filter((row) => row.comparable).length;
  const facts = selected.map((row) => row.facts);
  return {
    baseline: geographicEvidenceSchema.parse({
      version, kind: "baseline", scenario: "localized_delivery_strategy", scope, evidenceId: ids.id(),
      availability: availability(mappedPickupCount || null, pickups.length - eligibleObservationCount + Number(comparableClusterCount === 0)),
      limitations: geographicLimitations.values,
      chart: { series: [series("payout_per_recorded_mile", facts.filter((row) => row.eligibleForComparison).map((row) => row.payoutPerRecordedMile))] },
      gridDegrees, minimumEligibleObservations, clusters: facts,
      coverage: {
        recordedPickupCount: pickups.length, mappedPickupCount, missingMerchantCoordinatesCount, invalidMerchantCoordinatesCount,
        eligibleObservationCount, excludedObservationCount: pickups.length - eligibleObservationCount,
        totalClusterCount: clusters.length, comparableClusterCount, omittedClusterCount: clusters.length - selected.length
      }
    }),
    browserMap: merchantMapSchema.parse({ version, clusters: selected.map((row) => row.map) })
  };
}
