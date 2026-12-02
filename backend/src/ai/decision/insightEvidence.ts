import { z } from "zod";
import { windows, windowSchema } from "./dayparts.js";
import { limitations, ratio, series, type Chart } from "./evidence.js";
import type { economicStrategyEvidenceSchema } from "./economics.js";
import { decisionStrategySchema, type Action, type Claim, type Focus, type InsightSelection } from "./insightContract.js";
import type { captureDecisionEvidence } from "./snapshot.js";
import { AnalystError } from "../types.js";

type Snapshot = Awaited<ReturnType<typeof captureDecisionEvidence>>;
type ScenarioSnapshot<S> = Extract<Snapshot, { scenario: S }>;
type Window = z.infer<typeof windowSchema>;
type Strategy = z.infer<typeof decisionStrategySchema>;
type EvidenceId = Claim["evidenceIds"][number];
type EconomicStrategy = z.infer<typeof economicStrategyEvidenceSchema>["recent"][number];
type Metric = Readonly<Chart["series"][number]["points"][number]> & {
  readonly sampleCount: number; readonly excludedCount: number; readonly availability: string;
};
type Candidate = {
  claim: Claim;
  window?: Window;
  focus?: Focus;
  cluster?: string;
  strategy?: Strategy;
};
type Recommendation = { text: string; parameters: Action; evidenceIds: string[] } & {
  schedule?: ScenarioSnapshot<"platform_time_allocation">["provider"]["baseline"]["crossover"];
  guardrails?: { minimumPayoutPerSessionHour: number; maximumDrivenMilesPerSessionHourExclusive: number };
};

const platformLabel = { uber_eats: "Uber Eats", doordash: "DoorDash" };
const strategyLabel = {
  wide_area_marathon: "wide-area", home_based_multi_order: "home-based multi-order",
  eastvale_local_only: "local-only", other: "other", unclassified: "unclassified"
};
const focusLabel = {
  payout: "linked payouts", mileage: "total driven miles", time: "elapsed session time",
  vehicle_cost: "driven miles and vehicle-cost inputs", strategy_mix: "strategy and shift mix"
};
const pilotLimitations = limitations("strategyDayparts").values;

function projectStrategy({ strategy, sessionCount, observed, matchedEconomics }: Readonly<EconomicStrategy>) {
  return { strategy, sessionCount, matched: {
    payout: matchedEconomics.recordedPayout, profitPerHour: matchedEconomics.estimatedEconomicProfitPerHour,
    hours: matchedEconomics.sessionHours, miles: matchedEconomics.drivenMiles
  }, completePayoutPerHour: observed.payoutPerSessionHour };
}

const noArguments = z.strictObject({});
const strategyArguments = z.strictObject({ strategy: decisionStrategySchema });
function tool<T>(name: string, description: string, schema: z.ZodType<T>, read: (args: T) => unknown) {
  const parameters = z.toJSONSchema(schema);
  delete parameters.$schema;
  return {
    definition: { type: "function" as const, name, description, parameters, strict: true },
    prepare(args: unknown) {
      const parsed = schema.safeParse(args);
      if (!parsed.success) throw new AnalystError("invalid_tool_arguments");
      const argumentsJson = JSON.stringify(parsed.data);
      return { key: `${name}:${argumentsJson}`, argumentsJson, read: () => read(parsed.data) };
    }
  };
}

function evidenceCatalog() {
  const references = new Map<string, { evidenceId: string; label: string; metric?: Metric }>();
  const candidates: Candidate[] = [];
  return {
    candidates,
    label(evidenceId: EvidenceId, label: string, metric?: Metric) {
      references.set(evidenceId, { evidenceId, label, ...(metric ? { metric } : {}) });
      return evidenceId;
    },
    metric(label: string, metric: Metric) {
      return this.label(metric.evidenceId, label, metric);
    },
    claim(type: Claim["type"], insight: string, evidenceIds: EvidenceId[], uncertainty: Claim["uncertainty"], context: Omit<Candidate, "claim"> = {}) {
      candidates.push({ claim: { type, insight, evidenceIds, uncertainty }, ...context });
    },
    references(ids: string[]) {
      return [...new Set(ids)].map((id) => references.get(id)!).filter(Boolean);
    }
  };
}
type Catalog = ReturnType<typeof evidenceCatalog>;

function action(parameters: Action, text: string, evidenceIds: string[], extra?: Pick<Recommendation, "schedule" | "guardrails">): Recommendation {
  return { parameters, text, evidenceIds, ...extra };
}

function platformPolicy(snapshot: ScenarioSnapshot<"platform_time_allocation">, catalog: Catalog, signal: AbortSignal) {
  const { chart, crossover, ...baseline } = snapshot.provider.baseline;
  const summary = "Platform-specific online exposure is missing, so these records cannot establish offer rates or platform superiority.";
  const payout = [];
  for (const row of baseline.windows) {
    const { window } = row;
    for (const platform of row.platforms) {
      const label = `${platformLabel[platform.platform]} ${window}`;
      const offers = catalog.metric(`${label} recorded offers`, platform.recordedOffers);
      catalog.metric(`${label} completed deliveries`, platform.completedDeliveries);
      const knownPayout = catalog.metric(`${label} known completed-delivery payout`, platform.knownPayout);
      payout.push(platform.knownPayout);
      if (platform.recordedOffers.value !== null && platform.recordedOffers.sampleCount > 0) {
        const other = baseline.windows.find((other) => other.window !== window)!;
        const otherOffers = other.platforms.find((item) => item.platform === platform.platform)!.recordedOffers;
        if (otherOffers.value === null || platform.recordedOffers.value === otherOffers.value) {
          catalog.claim("recorded_offers", `The records include ${label} offer counts that can serve as a baseline for measured exposure.`,
            [offers], "recorded_observations", { window });
        } else if (platform.recordedOffers.value > otherOffers.value) {
          catalog.claim("recorded_offers", `${platformLabel[platform.platform]} has more recorded offers at ${window} than at ${other.window}, a count pattern to test with measured exposure.`,
            [offers, otherOffers.evidenceId], "recorded_observations", { window });
        }
      }
      if (platform.knownPayout.value !== null) {
        catalog.claim("completed_payout", `Known payouts from completed ${label} deliveries give that window a payout baseline to test.`,
          [knownPayout], "recorded_observations", { window });
      }
    }
  }
  catalog.claim("coverage_only", "Recording exposure in both weekday windows would make future comparisons more informative.",
    [baseline.evidenceId], "limited_coverage");
  return {
    baseline, summary, verdict: null, keyEvidenceIds: [baseline.evidenceId], chart: { series: [...chart.series, series("recorded_payout", payout)] },
    tools: [tool("paired_offers", "Inspect manually recorded offer counts for sessions that recorded both platforms, by weekday window.", noArguments, () => {
      const { chart: _chart, ...paired } = snapshot.provider.readOptionalEvidence("paired_offers", {}, signal);
      for (const row of paired.windows) {
        const ids = row.platforms.map(({ platform, recordedOffers }) =>
          catalog.metric(`${platformLabel[platform]} paired ${row.window} recorded offers`, recordedOffers));
        if (row.pairedObservationCount && row.platforms.every((platform) => platform.recordedOffers.value !== null)) {
          catalog.claim("paired_offers", `The ${row.window} records include sessions with offer counts for both platforms and give a starting point for matched logging.`,
            ids, "recorded_observations", { window: row.window });
        }
      }
      return paired;
    })],
    resolve(candidate: Candidate, parameters: Action) {
      const { evidenceIds } = candidate.claim;
      if (parameters.type === "balanced_platform_test" && parameters.window === candidate.window) {
        return action(parameters, `Follow the balanced next-week schedule and use ${parameters.window} as the primary readout while recording online minutes, offers, completions, and payouts for each platform.`,
          evidenceIds, { schedule: crossover });
      }
      if (parameters.type === "record_platform_exposure" && parameters.window === (candidate.window ?? null)) {
        const slots = windows.filter((slot) => parameters.window === null || parameters.window === slot.window)
          .map((slot) => `${slot.window} (${slot.startLocal}–${slot.endLocal})`).join(" and ");
        return action(parameters, `Log each platform’s actual online minutes, offers, completions, and payouts on weekdays during ${slots} local time.`, evidenceIds);
      }
    }
  };
}

function economicPolicy(snapshot: ScenarioSnapshot<"profitability_diagnosis">, catalog: Catalog, signal: AbortSignal) {
  const { chart, ...baseline } = snapshot.provider.baseline;
  const { changes, premise } = baseline.comparison;
  const profitChange = changes.estimatedEconomicProfitPerHour;
  const payoutChange = changes.matchedRecordedPayout;
  const comparableProfit = premise !== "indeterminate";
  const profitDeclined = comparableProfit && profitChange.absoluteChange! < 0;
  const keyEvidenceIds: string[] = [baseline.evidenceId];
  for (const [label, period] of [["Previous", baseline.previous], ["Recent", baseline.recent]] as const) {
    const matched = period.matchedEconomics;
    const observed = period.observed;
    catalog.metric(`${label} matched recorded payout`, matched.recordedPayout);
    catalog.metric(`${label} matched modeled economic profit`, matched.estimatedEconomicProfit);
    catalog.metric(`${label} matched modeled economic profit per session hour`, matched.estimatedEconomicProfitPerHour);
    catalog.metric(`${label} complete-session payout`, observed.completeSessionPayout);
    catalog.metric(`${label} known recorded-pickup payout`, period.recordedPickupPayout);
    catalog.metric(`${label} complete-payout session payout per hour`, observed.payoutPerSessionHour);
    catalog.metric(`${label} recorded session miles`, observed.drivenMiles);
  }
  function recordChange(focus: Focus, subject: string, change: typeof changes.drivenMiles) {
    if (change.absoluteChange === null || change.absoluteChange === 0) return false;
    const refs = [change.previousEvidenceId, change.recentEvidenceId];
    keyEvidenceIds.push(...refs);
    const direction = change.absoluteChange < 0 ? "fell" : "rose";
    catalog.claim("observed_change", `${subject} ${direction} in the available recorded cohorts.`, refs,
      "recorded_observations", { focus });
    return true;
  }

  const before = baseline.previous.observed;
  const after = baseline.recent.observed;
  const hoursIds = [catalog.metric("Previous eligible recorded session hours", before.sessionHours),
    catalog.metric("Recent eligible recorded session hours", after.sessionHours)];
  const beforeHours = before.sessionHours.value;
  const afterHours = after.sessionHours.value;
  const hoursChanged = beforeHours !== null && afterHours !== null && beforeHours !== afterHours;
  let verdict: "verified_profit_decline" | "premise_not_supported" | "observed_changes_only" | "insufficient_evidence";
  let summary: string;
  if (comparableProfit) {
    keyEvidenceIds.push(profitChange.previousEvidenceId, profitChange.recentEvidenceId,
      payoutChange.previousEvidenceId, payoutChange.recentEvidenceId);
    verdict = profitDeclined ? "verified_profit_decline" : "premise_not_supported";
    summary = premise === "supported"
      ? "Recorded payout rose while modeled economic profit per session hour fell in matching eligible cohorts."
      : profitDeclined
        ? "Modeled economic profit per session hour fell in matching eligible cohorts while recorded payout held steady or fell."
        : "Matching eligible cohorts do not support a decline in modeled economic profit per session hour.";
    if (profitDeclined && changes.payoutPerSessionHour.absoluteChange !== null && changes.payoutPerSessionHour.absoluteChange < 0) {
      catalog.claim("possible_factor", "Lower recorded payout per session hour is a plausible contributor to investigate.",
        [changes.payoutPerSessionHour.previousEvidenceId, changes.payoutPerSessionHour.recentEvidenceId], "hypothesis", { focus: "payout" });
    }
  } else {
    const changed = [
      recordChange("payout", "Complete-session payout", changes.completeSessionPayout),
      recordChange("payout", "Payout per hour for complete-payout sessions", changes.payoutPerSessionHour),
      recordChange("payout", "Known pickup payout", changes.recordedPickupPayout),
      recordChange("mileage", "Recorded session mileage", changes.drivenMiles)
    ];
    if (hoursChanged) {
      keyEvidenceIds.push(...hoursIds);
      catalog.claim("observed_change", `Eligible recorded session hours ${afterHours < beforeHours ? "fell" : "rose"} across the periods.`,
        hoursIds, "recorded_observations", { focus: "time" });
    }
    verdict = changed.some(Boolean) || hoursChanged ? "observed_changes_only" : "insufficient_evidence";
    summary = verdict === "observed_changes_only"
      ? "Recorded payout, mileage, or time changed, while coverage is insufficient to verify a profit-per-hour change."
      : "The available records are insufficient to verify a change in modeled economic profit per session hour.";
  }
  catalog.claim("coverage_only", "Review session linkage, recorded mileage, payout completeness, and vehicle costs before interpreting the comparison.",
    [baseline.evidenceId], comparableProfit ? "recorded_observations" : "limited_coverage");

  const previous = baseline.previous.matchedEconomics;
  const recent = baseline.recent.matchedEconomics;
  function rateFactor(focus: "vehicle_cost" | "mileage", label: string, earlier: Metric, later: Metric) {
    const rates = [ratio(earlier.value, previous.sessionHours.value), ratio(later.value, recent.sessionHours.value)];
    if (!profitDeclined || rates[0] === null || rates[1] === null || rates[1] <= rates[0]) return;
    const refs = [catalog.metric(`Previous matched ${label}`, earlier), catalog.metric(`Recent matched ${label}`, later),
      catalog.metric("Previous matched session hours", previous.sessionHours), catalog.metric("Recent matched session hours", recent.sessionHours)];
    catalog.claim("possible_factor", `Higher ${label} per matched session hour is a plausible contributor to investigate.`, refs,
      "hypothesis", { focus });
  }

  const projectPeriod = ({ observed, matchedEconomics, ...period }: typeof baseline.recent) => {
    const { vehicleCosts: _vehicleCosts, ...observedFacts } = observed;
    const { vehicleCosts: _costs, drivenMiles: _miles, ...matchedFacts } = matchedEconomics;
    return { ...period, observed: observedFacts, matchedEconomics: matchedFacts };
  };
  return {
    baseline: { ...baseline, previous: projectPeriod(baseline.previous), recent: projectPeriod(baseline.recent) },
    chart, keyEvidenceIds, summary, verdict,
    tools: [
      tool("matched_cost_components", "Inspect vehicle cost components, driven miles and elapsed hours from the baseline matched economic cohorts.", noArguments, () => {
        rateFactor("vehicle_cost", "modeled vehicle costs", previous.vehicleCosts.fullVehicleCost, recent.vehicleCosts.fullVehicleCost);
        rateFactor("mileage", "driven miles", previous.drivenMiles, recent.drivenMiles);
        return [previous, recent].map(({ sessionHours, drivenMiles, vehicleCosts }, index) =>
          ({ period: index ? "recent" : "previous", sessionHours, drivenMiles, vehicleCosts }));
      }),
      tool("strategy_comparison", "Inspect recorded session counts and matched economics for a selected strategy in each period.", strategyArguments, ({ strategy }) => {
        const comparison = snapshot.provider.readOptionalEvidence("strategy_comparison", {}, signal);
        const before = comparison.previous.find((row) => row.strategy === strategy)!;
        const after = comparison.recent.find((row) => row.strategy === strategy)!;
        const totals = [baseline.previous.coverage.wholeSessionCount, baseline.recent.coverage.wholeSessionCount];
        const [formerShare, currentShare] = [ratio(before.sessionCount, totals[0]), ratio(after.sessionCount, totals[1])];
        if (profitDeclined && strategy !== "unclassified" && formerShare !== null && currentShare !== null && formerShare !== currentShare) {
          catalog.label(comparison.evidenceId, "Recorded strategy comparison");
          catalog.claim("possible_factor", `The ${strategyLabel[strategy]} strategy’s share of recorded sessions changed, which makes the strategy mix worth testing.`,
            [comparison.evidenceId], "hypothesis", { focus: "strategy_mix" });
        }
        return { evidenceId: comparison.evidenceId, wholeSessionCounts: totals, previous: projectStrategy(before), recent: projectStrategy(after) };
      })
    ],
    resolve(candidate: Candidate, parameters: Action) {
      const { evidenceIds } = candidate.claim;
      if (parameters.type === "audit_session_coverage") {
        return action(parameters, "Check both periods for missing session links, mileage, payouts, and vehicle-cost inputs before comparing profit per hour.", evidenceIds);
      }
      if (parameters.type === "repeat_matched_sessions" && parameters.focus === candidate.focus) {
        return action(parameters, `Compare repeat sessions within the same weekday window and strategy while logging ${focusLabel[parameters.focus]} and checking complete payout and cost coverage.`, evidenceIds);
      }
    }
  };
}

function geographicPolicy(snapshot: ScenarioSnapshot<"localized_delivery_strategy">, catalog: Catalog, signal: AbortSignal) {
  const { chart, ...baseline } = snapshot.provider.baseline;
  const eligibleClusters = new Map<string, { label: string; evidenceIds: string[] }>();
  const benchmarks = new Map<string, { evidenceIds: string[]; guardrails: NonNullable<Recommendation["guardrails"]> }>();
  baseline.clusters.forEach((cluster, index) => {
    const label = `Pickup area ${index + 1}`;
    catalog.label(cluster.evidenceId, label);
    if (!cluster.eligibleForComparison || cluster.payoutPerRecordedMile.value === null) return;
    const rate = catalog.metric(`${label} payout per recorded delivery mile`, cluster.payoutPerRecordedMile);
    eligibleClusters.set(cluster.evidenceId, { label, evidenceIds: [cluster.evidenceId, rate] });
    catalog.claim("pickup_cluster", "This pickup area has enough eligible delivery observations to consider for a mileage experiment.",
      [cluster.evidenceId, rate], "recorded_observations", { cluster: cluster.evidenceId });
  });
  catalog.claim("coverage_only", "A useful local comparison needs linked payouts and total mileage from matched sessions.",
    [baseline.evidenceId], "limited_coverage");

  return {
    baseline, chart, keyEvidenceIds: [baseline.evidenceId], verdict: null,
    summary: eligibleClusters.size
      ? "Pickup-area payout per recorded delivery mile can identify where to test, while whole-session mileage measures the outcome."
      : "There are too few eligible pickup observations to identify a localized experiment area.",
    tools: [
      tool("strategy_comparison", "Inspect whole-session performance for a selected strategy independently of pickup areas.", strategyArguments, ({ strategy }) => {
        const comparison = snapshot.provider.readOptionalEvidence("strategy_comparison", {}, signal);
        return { evidenceId: comparison.evidenceId, recent: projectStrategy(comparison.recent.find((row) => row.strategy === strategy)!) };
      }),
      tool("strategy_dayparts", "Inspect linked payout, elapsed hours and total mileage from the same eligible weekday sessions for a strategy.", strategyArguments, ({ strategy }) => {
        const comparison = snapshot.provider.readOptionalEvidence("strategy_comparison", {}, signal);
        const group = comparison.recentByDaypart.strategies.find((row) => row.strategy === strategy)!;
        for (const row of group.windows) {
          const { window, payoutPerSessionHour, sessionHours, drivenMiles } = row;
          const mileageRate = ratio(drivenMiles.value, sessionHours.value);
          if (payoutPerSessionHour.value === null || payoutPerSessionHour.value <= 0 || mileageRate === null || mileageRate <= 0
            || strategy === "unclassified") continue;
          const label = `Recorded ${strategyLabel[strategy]} ${window} sessions`;
          const refs = [catalog.label(row.evidenceId, label), catalog.metric(`${label} payout per hour`, payoutPerSessionHour),
            catalog.metric(`${label} total driven miles`, drivenMiles), catalog.metric(`${label} elapsed hours`, sessionHours)];
          benchmarks.set(`${strategy}:${window}`, { evidenceIds: refs,
            guardrails: { minimumPayoutPerSessionHour: payoutPerSessionHour.value, maximumDrivenMilesPerSessionHourExclusive: mileageRate } });
          catalog.claim("session_daypart", `Recorded weekday ${window} sessions with the ${strategyLabel[strategy]} strategy give a payout and driving benchmark.`,
            refs, "recorded_observations", { window, strategy });
        }
        return { cohort: comparison.recentByDaypart.cohort, group };
      })
    ],
    resolve(candidate: Candidate, parameters: Action) {
      if (parameters.type === "collect_local_session_data") {
        return action(parameters, "Record complete linked payouts, elapsed hours, and total driven miles for comparable weekday sessions before testing a local pickup area.", candidate.claim.evidenceIds);
      }
      if (parameters.type !== "localized_pilot") return;
      const { clusterEvidenceId, window, strategy } = parameters;
      const cluster = eligibleClusters.get(clusterEvidenceId);
      const benchmark = benchmarks.get(`${strategy}:${window}`);
      const matches = candidate.cluster === clusterEvidenceId || (candidate.window === window && candidate.strategy === strategy);
      if (!cluster || !benchmark || !matches) return;
      const slot = windows.find((slot) => slot.window === window)!;
      return action(parameters, `Compare equal-duration ${strategyLabel[strategy]} weekday ${window} sessions (${slot.startLocal}–${slot.endLocal} local time) with and without a focus on ${cluster.label.toLowerCase()}, and keep the change only if payout per hour meets the floor and driven miles per hour fall below the cap.`,
        [...new Set([...candidate.claim.evidenceIds, ...cluster.evidenceIds, ...benchmark.evidenceIds])], { guardrails: benchmark.guardrails });
    }
  };
}

export function createInsightEvidence(snapshot: Snapshot, signal: AbortSignal) {
  const catalog = evidenceCatalog();
  const { scenario, browserMap } = snapshot;
  const { scope, evidenceId, availability, limitations, version } = snapshot.provider.baseline;
  catalog.label(evidenceId, "Baseline evidence and coverage");
  const policy = scenario === "platform_time_allocation" ? platformPolicy(snapshot, catalog, signal)
    : scenario === "profitability_diagnosis" ? economicPolicy(snapshot, catalog, signal)
      : geographicPolicy(snapshot, catalog, signal);
  const chartIds = policy.chart.series.flatMap((row) => row.points.map((point) => point.evidenceId));
  const pickupMap = scenario === "localized_delivery_strategy" ? {
    ...browserMap,
    rankedAreas: snapshot.provider.baseline.clusters.filter(({ eligibleForComparison }) => eligibleForComparison)
      .map(({ evidenceId, payoutPerRecordedMile }, index) => ({
        clusterEvidenceId: evidenceId, metricEvidenceId: payoutPerRecordedMile.evidenceId, number: index + 1
      }))
  } : null;
  return {
    policy,
    base: { analysisScope: scope, dataAvailability: availability, premiseStatus: policy.verdict,
      diagram: { chart: policy.chart, pickupMap }, evidenceVersion: version },
    evidenceReferences(ids: string[] = []) {
      return catalog.references([...policy.keyEvidenceIds, ...ids, ...chartIds]);
    },
    materialLimitations: [...limitations],
    claims() { return catalog.candidates.map(({ claim }) => claim); },
    select(proposal: InsightSelection) {
      const candidate = catalog.candidates.find(({ claim }) => claim.type === proposal.type && claim.insight === proposal.insight &&
        claim.uncertainty === proposal.uncertainty && claim.evidenceIds.length === proposal.evidenceIds.length &&
        claim.evidenceIds.every((id, index) => id === proposal.evidenceIds[index]));
      if (!candidate) throw new AnalystError("ungrounded_answer");
      const recommendation = policy.resolve(candidate, proposal.recommendation);
      if (!recommendation) throw new AnalystError("invalid_recommendation");
      const { insight, ...claim } = candidate.claim;
      return { insight, claim, recommendation,
        limitations: recommendation.parameters.type === "localized_pilot" ? pilotLimitations : [] };
    }
  };
}
