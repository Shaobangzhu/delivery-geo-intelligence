import { dashboardQuery, type Category, type DashboardData, type Period } from "./api";

export interface EfficiencyMetric {
  value: number | null;
  unit: "USD" | "USD/hour" | "USD/mile" | "hours" | "miles";
  sampleCount: number;
  excludedCount: number;
  reconstructedSampleCount?: number;
  reasons: string[];
}
export interface SessionEfficiency {
  categoryScope: "all";
  sessionCount: number;
  reconstructedSessionCount: number;
  linkedDeliveryCount: number;
  missingPayoutCount: number;
  incompleteSessionCount: number;
  knownPayoutTotal: EfficiencyMetric;
  durationHours: EfficiencyMetric;
  totalMiles: EfficiencyMetric;
  payoutPerSessionHour: EfficiencyMetric;
  payoutPerSessionMile: EfficiencyMetric;
  vehicleCost: { basis: "current_profile"; knownAndEstimatedCost: EfficiencyMetric; fullEconomicCost: EfficiencyMetric };
  estimatedEconomicProfit: EfficiencyMetric;
  estimatedEconomicProfitPerHour: EfficiencyMetric;
}
export type SessionEvidence = "recorded" | "include_reconstructed";
export interface EfficiencyData {
  filters: DashboardData["filters"];
  deliveryEfficiency: { deliveryCount: number; knownPayoutTotal: EfficiencyMetric; payoutPerRecordedHour: EfficiencyMetric; payoutPerRecordedMile: EfficiencyMetric };
  sessionEfficiency: SessionEfficiency;
  sessionEvidence: { mode: SessionEvidence; recordedSessionCount: number; reconstructedSessionCount: number };
  strategyComparison: (SessionEfficiency & { strategy: string })[];
  dataQuality: Record<string, number>;
}
export async function loadEfficiency(period: Period, category: Category, signal?: AbortSignal, year?: number,
  sessionEvidence: SessionEvidence = "recorded"): Promise<EfficiencyData> {
  const query = dashboardQuery(period, category, year);
  if (sessionEvidence === "include_reconstructed") query.set("sessionEvidence", sessionEvidence);
  const response = await fetch(`/api/efficiency?${query}`, { signal });
  if (!response.ok) throw new Error("Efficiency analytics are unavailable. Try again.");
  return response.json() as Promise<EfficiencyData>;
}
