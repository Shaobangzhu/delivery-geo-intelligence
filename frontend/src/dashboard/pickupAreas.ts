import type { InsightResponse } from "./aiApi";

type GeographicInsight = Extract<InsightResponse, { questionId: "localized_delivery_strategy" }>;
type PickupCluster = NonNullable<GeographicInsight["diagram"]["pickupMap"]>["clusters"][number];

const colors = ["#1955a5", "#006965", "#925000", "#6741a1", "#a02656", "#397023",
  "#3d527b", "#9b3825", "#355c32", "#724950", "#255a76", "#574330"];

export function pickupAreas(result: GeographicInsight) {
  const map = result.diagram.pickupMap;
  if (!map?.rankedAreas) return [];
  const clusters = new Map(map.clusters.map((cluster) => [cluster.evidenceId, cluster]));
  const references = new Map(result.evidenceReferences.map((reference) => [reference.evidenceId, reference]));
  const recommendation = result.recommendation?.parameters;

  return [...map.rankedAreas].sort((a, b) => a.number - b.number).map(({ clusterEvidenceId, metricEvidenceId, number }) => {
    // The wire validator requires a unique cluster and a matching, eligible metric for every rank.
    const cluster = clusters.get(clusterEvidenceId)!;
    const reference = references.get(metricEvidenceId)!;
    const metric = reference.metric!;
    return {
      clusterEvidenceId, metricEvidenceId, cellId: cluster.cellId, number,
      label: `Pickup area ${number}`, color: colors[number - 1], payoutPerMile: metric.value!,
      includedCount: metric.sampleCount, excludedCount: metric.excludedCount, merchants: cluster.merchants,
      recommended: recommendation?.type === "localized_pilot" && recommendation.clusterEvidenceId === clusterEvidenceId
    } satisfies PickupArea;
  });
}

export interface PickupArea {
  clusterEvidenceId: PickupCluster["evidenceId"];
  metricEvidenceId: PickupCluster["evidenceId"];
  cellId: string;
  number: number;
  label: string;
  color: string;
  payoutPerMile: number;
  includedCount: number;
  excludedCount: number;
  merchants: PickupCluster["merchants"];
  recommended: boolean;
}

export interface InsightOverlay {
  areas: PickupArea[];
  selectedAreaId?: PickupArea["clusterEvidenceId"];
  focusRequest?: { areaId: PickupArea["clusterEvidenceId"] };
  listHover?: PickupArea["clusterEvidenceId"];
  listFocus?: PickupArea["clusterEvidenceId"];
  mapHover?: PickupArea["clusterEvidenceId"];
}

export type AreaInteraction =
  | { type: "listHover" | "listFocus" | "mapHover"; areaId?: PickupArea["clusterEvidenceId"] }
  | { type: "mapSelect"; areaId: PickupArea["clusterEvidenceId"] };

export function previewAreaId(overlay: InsightOverlay | null | undefined) {
  return overlay?.mapHover ?? overlay?.listHover ?? overlay?.listFocus;
}
