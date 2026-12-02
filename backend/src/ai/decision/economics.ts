import { z } from "zod";
import { aggregateSessionEfficiency, calculateSessionEfficiency } from "../../efficiency.js";
import { strategySchema, type VehicleEconomicsProfile } from "../../sessionModel.js";
import { classifyOperatingSessions, operatingHoursShape, operatingWindowLabel, windows, windowSchema } from "./dayparts.js";
import { availability, availabilitySchema, chartSchema, countSchema, evidenceIdSchema, finite, limitations, metricSchema, money, nonnegative, ratio, series, sum, version, type EvidenceIds } from "./evidence.js";
import { decimal, decimalNumber, hourly, hourlyChange, recordedMoney, subtractMoney, totalMoney, type Decimal } from "./money.js";
import type { DeliveryObservation, SessionSelection } from "./observations.js";
import { contains, economicScopeSchema, geographicScopeSchema, type Interval } from "./scope.js";

const costSchema = z.strictObject({
  energy: metricSchema("USD"),
  tireWear: metricSchema("USD"),
  depreciation: metricSchema("USD"),
  fullVehicleCost: metricSchema("USD")
});
const observedSchema = z.strictObject({
  knownPayout: metricSchema("USD"),
  completeSessionPayout: metricSchema("USD"),
  sessionHours: metricSchema("hours"),
  drivenMiles: metricSchema("miles"),
  payoutPerSessionHour: metricSchema("USD/hour"),
  payoutPerSessionMile: metricSchema("USD/mile"),
  vehicleCosts: costSchema
});
const matchedSchema = z.strictObject({
  recordedPayout: metricSchema("USD"),
  sessionHours: metricSchema("hours"),
  drivenMiles: metricSchema("miles"),
  vehicleCosts: costSchema,
  estimatedEconomicProfit: metricSchema("USD"),
  estimatedEconomicProfitPerHour: metricSchema("USD/hour")
});
const coverageSchema = z.strictObject({
  wholeSessionCount: countSchema,
  excludedBoundarySessionCount: countSchema,
  excludedInvalidSessionCount: countSchema,
  excludedPendingSessionCount: countSchema,
  excludedSessionWithOutOfIntervalPickupCount: countSchema,
  emptySessionCount: countSchema,
  sessionsWithMissingPayoutCount: countSchema,
  sessionsWithIncompleteCostCount: countSchema,
  completePayoutSessionCount: countSchema,
  matchedEconomicSessionCount: countSchema,
  recordedPickupCount: countSchema,
  pickupsOutsideEligibleSessions: countSchema
});
const periodSchema = z.strictObject({
  coverage: coverageSchema,
  recordedPickupPayout: metricSchema("USD"),
  observed: observedSchema,
  matchedEconomics: matchedSchema
});
const changeSchema = z.strictObject({
  evidenceId: evidenceIdSchema,
  previousEvidenceId: evidenceIdSchema,
  recentEvidenceId: evidenceIdSchema,
  unit: z.enum(["USD", "USD/hour", "miles"]),
  absoluteChange: z.number().finite().nullable(),
  percentageChange: z.number().finite().nullable()
});
const economicLimitations = limitations("sample", "sessionScope", "profit", "comparison", "fallback", "precision");
const strategyLimitations = limitations("sample", "sessionScope", "profit", "fallback");
const geographicStrategyLimitations = limitations("sample", "sessionScope", "profit", "fallback", "strategyDayparts");
const base = {
  version: z.literal(version),
  evidenceId: evidenceIdSchema,
  availability: availabilitySchema,
  costBasis: z.literal("current_profile"),
  profitBasis: z.literal("pre_tax_excluding_unallocated_prop22"),
  chart: chartSchema
};
export const economicEvidenceSchema = z.strictObject({
  ...base,
  scenario: z.literal("profitability_diagnosis"),
  scope: economicScopeSchema,
  kind: z.literal("baseline"),
  limitations: economicLimitations.schema,
  recent: periodSchema,
  previous: periodSchema,
  comparison: z.strictObject({
    premise: z.enum(["supported", "contradicted", "indeterminate"]),
    alternativeBasis: z.enum(["complete_payout_sessions", "recorded_delivery_payout", "recorded_session_miles", "unavailable"]).nullable(),
    changes: z.strictObject({
      matchedRecordedPayout: changeSchema,
      estimatedEconomicProfit: changeSchema,
      estimatedEconomicProfitPerHour: changeSchema,
      completeSessionPayout: changeSchema,
      recordedPickupPayout: changeSchema,
      payoutPerSessionHour: changeSchema,
      drivenMiles: changeSchema
    })
  })
});

const strategyGroups = [...strategySchema.options, "unclassified"] as const;
const strategyRow = z.strictObject({
  strategy: z.enum(strategyGroups),
  sessionCount: countSchema,
  observed: observedSchema,
  matchedEconomics: matchedSchema
});
const strategyBase = z.strictObject({
  ...base,
  kind: z.literal("strategy_comparison"),
  limitations: strategyLimitations.schema,
  recent: z.array(strategyRow).length(strategyGroups.length)
});
export const economicStrategyEvidenceSchema = strategyBase.extend({
  scenario: z.literal("profitability_diagnosis"),
  scope: economicScopeSchema,
  previous: z.array(strategyRow).length(strategyGroups.length)
});
export const geographicStrategyEvidenceSchema = strategyBase.extend({
  scenario: z.literal("localized_delivery_strategy"),
  scope: geographicScopeSchema,
  limitations: geographicStrategyLimitations.schema,
  recentByDaypart: z.strictObject({
    operatingDays: z.literal("monday_friday"),
    cohort: z.literal("whole_sessions_with_complete_linked_payout_and_recorded_mileage"),
    excludedPeriodBoundarySessionCount: countSchema,
    strategies: z.array(z.strictObject({
      strategy: z.enum(strategyGroups),
      wholeSessionCount: countSchema,
      outsideOperatingWindowCount: countSchema,
      crossingOperatingWindowCount: countSchema,
      invalidDurationCount: countSchema,
      windows: z.array(z.strictObject({
        evidenceId: evidenceIdSchema,
        window: windowSchema,
        ...operatingHoursShape,
        sessionObservationCount: countSchema,
        eligibleSessionCount: countSchema,
        excludedSessionCount: countSchema,
        exclusions: z.strictObject({
          incompleteAssociationCount: countSchema,
          incompleteLinkedPayoutCount: countSchema,
          missingOrInvalidMileageCount: countSchema
        }),
        recordedPayout: metricSchema("USD"),
        sessionHours: metricSchema("hours"),
        drivenMiles: metricSchema("miles"),
        payoutPerSessionHour: metricSchema("USD/hour")
      })).length(windows.length)
    })).length(strategyGroups.length)
  })
});

type SessionCalculation = ReturnType<typeof calculateEconomicObservations>["rows"][number];
const usd = (amount: Decimal | null) => amount === null ? null : money(decimalNumber(amount));
const payouts = (rows: DeliveryObservation[]) => rows.flatMap(({ payout }) => nonnegative(payout) ? [payout] : []);
const elapsed = (rows: SessionCalculation[]) => rows.reduce((total, row) => total + row.milliseconds, 0n);
const hasIntactLinks = (row: SessionSelection["records"][number]) => !row.pending && row.inSession.length === row.linked.length;
function costMetrics(rows: SessionCalculation[], total: number, ids: EvidenceIds) {
  function cost(value: (row: SessionCalculation) => number | null) {
    const values = rows.map(value).filter((amount): amount is number => amount !== null);
    return ids.metric("USD", usd(recordedMoney(values)), values.length, total);
  }
  return {
    energy: cost((row) => row.vehicleCost.amounts.energy),
    tireWear: cost((row) => row.vehicleCost.amounts.tireWear),
    depreciation: cost((row) => row.vehicleCost.amounts.depreciation),
    fullVehicleCost: cost((row) => row.vehicleCost.fullEconomicCost)
  };
}

function economics(rows: SessionCalculation[], total: number, ids: EvidenceIds) {
  const all = aggregateSessionEfficiency(rows);
  const paid = rows.filter((row) => row.revenueComplete);
  const matched = rows.filter((row) => row.estimatedEconomicProfit !== null);
  const complete = aggregateSessionEfficiency(matched);
  const known = rows.flatMap(({ payout }) => payout === null ? [] : [payout]);
  const paidWithMiles = paid.filter((row) => row.totalMiles !== null && row.totalMiles > 0);
  const completePayout = totalMoney(paid.map((row) => row.payout!));
  const matchedPayout = totalMoney(matched.map((row) => row.payout!));
  const profit = totalMoney(matched.map((row) => row.profit!));
  const paidMilliseconds = elapsed(paid);
  const matchedMilliseconds = elapsed(matched);
  const metric = <U extends "hours" | "miles">(unit: U, source: { value: number | null; sampleCount: number }) =>
    ids.metric(unit, source.value, source.sampleCount, total);

  return {
    exact: { completePayout, matchedPayout, profit, paidMilliseconds, matchedMilliseconds },
    observed: {
      knownPayout: ids.metric("USD", usd(totalMoney(known)), known.length, total),
      completeSessionPayout: ids.metric("USD", usd(completePayout), paid.length, total),
      sessionHours: metric("hours", all.durationHours),
      drivenMiles: metric("miles", all.totalMiles),
      payoutPerSessionHour: ids.metric("USD/hour", hourly(completePayout, paidMilliseconds), paid.length, total),
      payoutPerSessionMile: ids.metric("USD/mile", paidWithMiles.length ? ratio(decimalNumber(totalMoney(paidWithMiles.map((row) => row.payout!))!),
        sum(paidWithMiles.map((row) => row.totalMiles!))) : null, paidWithMiles.length, total),
      vehicleCosts: costMetrics(rows, total, ids)
    },
    matchedEconomics: {
      recordedPayout: ids.metric("USD", usd(matchedPayout), matched.length, total),
      sessionHours: metric("hours", complete.durationHours),
      drivenMiles: metric("miles", complete.totalMiles),
      vehicleCosts: costMetrics(matched, total, ids),
      estimatedEconomicProfit: ids.metric("USD", usd(profit), matched.length, total),
      estimatedEconomicProfitPerHour: ids.metric("USD/hour", hourly(profit, matchedMilliseconds), matched.length, total)
    }
  };
}

export function calculateEconomicObservations(selection: SessionSelection, profile: VehicleEconomicsProfile | null) {
  const eligible = selection.records.filter(hasIntactLinks);
  const rows = eligible.map(({ session, linked }) => {
    const calculation = calculateSessionEfficiency(session, linked, profile);
    const payout = recordedMoney(payouts(linked));
    const profit = calculation.estimatedEconomicProfit === null ? null
      : subtractMoney(payout!, decimal(calculation.vehicleCost.fullEconomicCost!));
    return { ...calculation, payout, profit, milliseconds: BigInt(session.endedAt.getTime() - session.startedAt.getTime()) };
  });
  return { eligible, rows };
}

function period(scope: Interval, selection: SessionSelection, deliveries: DeliveryObservation[], profile: VehicleEconomicsProfile | null, ids: EvidenceIds) {
  const { eligible, rows } = calculateEconomicObservations(selection, profile);
  const pickups = deliveries.filter((row) => contains(row.pickedUpAt, scope));
  const eligibleIds = new Set(eligible.map(({ session }) => session._id.toHexString()));
  const coverage = {
    wholeSessionCount: selection.records.length,
    excludedBoundarySessionCount: selection.excludedBoundaryCrossingCount,
    excludedInvalidSessionCount: selection.invalidSessionCount,
    excludedPendingSessionCount: selection.records.filter((row) => row.pending).length,
    excludedSessionWithOutOfIntervalPickupCount: selection.records.filter((row) => !row.pending && row.inSession.length !== row.linked.length).length,
    emptySessionCount: rows.filter((row) => row.linkedDeliveryCount === 0).length,
    sessionsWithMissingPayoutCount: rows.filter((row) => row.missingPayoutCount > 0).length,
    sessionsWithIncompleteCostCount: rows.filter((row) => row.vehicleCost.completeness !== "complete").length,
    completePayoutSessionCount: rows.filter((row) => row.revenueComplete).length,
    matchedEconomicSessionCount: rows.filter((row) => row.estimatedEconomicProfit !== null).length,
    recordedPickupCount: pickups.length,
    pickupsOutsideEligibleSessions: pickups.filter((row) => !row.sessionId || !eligibleIds.has(row.sessionId.toHexString())).length
  };
  const knownPickups = payouts(pickups);
  const pickupPayout = recordedMoney(knownPickups);
  const recordedPickupPayout = ids.metric("USD", usd(pickupPayout), knownPickups.length, pickups.length);
  const { exact, ...metrics } = economics(rows, selection.records.length, ids);
  return { evidence: { coverage, recordedPickupPayout, ...metrics }, exact: { ...exact, pickupPayout } };
}

type Period = ReturnType<typeof period>["evidence"];
function completeCoverage({ coverage, matchedEconomics }: Period) {
  return matchedEconomics.recordedPayout.availability === "available"
    && matchedEconomics.estimatedEconomicProfit.availability === "available"
    && matchedEconomics.estimatedEconomicProfitPerHour.availability === "available"
    && coverage.pickupsOutsideEligibleSessions === 0
    && coverage.excludedBoundarySessionCount === 0 && coverage.excludedInvalidSessionCount === 0;
}

function change(previous: { evidenceId: string; value: number | null; unit: "USD" | "USD/hour" | "miles" },
  recent: typeof previous, ids: EvidenceIds, difference: () => number | null) {
  const absoluteChange = previous.value === null || recent.value === null ? null : difference();
  return {
    evidenceId: ids.id(), previousEvidenceId: previous.evidenceId, recentEvidenceId: recent.evidenceId, unit: recent.unit, absoluteChange,
    percentageChange: recent.value !== null && recent.value >= 0 && previous.value !== null && previous.value > 0 && absoluteChange !== null
      ? finite(absoluteChange / previous.value * 100) : null
  };
}

type EconomicScope = z.infer<typeof economicScopeSchema>;
type GeographicScope = z.infer<typeof geographicScopeSchema>;
const basis = { version, costBasis: "current_profile", profitBasis: "pre_tax_excluding_unallocated_prop22" } as const;

export function buildEconomicEvidence(scope: EconomicScope, current: SessionSelection, prior: SessionSelection,
  deliveries: DeliveryObservation[], profile: VehicleEconomicsProfile | null, ids: EvidenceIds) {
  const { evidence: previous, exact: before } = period(scope.previous, prior, deliveries, profile, ids);
  const { evidence: recent, exact: after } = period(scope.recent, current, deliveries, profile, ids);
  const matched = [previous.matchedEconomics, recent.matchedEconomics];
  const observed = [previous.observed, recent.observed];
  const changes = {
    matchedRecordedPayout: change(matched[0].recordedPayout, matched[1].recordedPayout, ids,
      () => usd(subtractMoney(after.matchedPayout!, before.matchedPayout!))),
    estimatedEconomicProfit: change(matched[0].estimatedEconomicProfit, matched[1].estimatedEconomicProfit, ids,
      () => usd(subtractMoney(after.profit!, before.profit!))),
    estimatedEconomicProfitPerHour: change(matched[0].estimatedEconomicProfitPerHour, matched[1].estimatedEconomicProfitPerHour, ids,
      () => hourlyChange(before.profit!, before.matchedMilliseconds, after.profit!, after.matchedMilliseconds)),
    completeSessionPayout: change(observed[0].completeSessionPayout, observed[1].completeSessionPayout, ids,
      () => usd(subtractMoney(after.completePayout!, before.completePayout!))),
    recordedPickupPayout: change(previous.recordedPickupPayout, recent.recordedPickupPayout, ids,
      () => usd(subtractMoney(after.pickupPayout!, before.pickupPayout!))),
    payoutPerSessionHour: change(observed[0].payoutPerSessionHour, observed[1].payoutPerSessionHour, ids,
      () => hourlyChange(before.completePayout!, before.paidMilliseconds, after.completePayout!, after.paidMilliseconds)),
    drivenMiles: change(observed[0].drivenMiles, observed[1].drivenMiles, ids,
      () => finite(observed[1].drivenMiles.value! - observed[0].drivenMiles.value!))
  };
  const complete = completeCoverage(previous) && completeCoverage(recent)
    && changes.matchedRecordedPayout.absoluteChange !== null && changes.estimatedEconomicProfitPerHour.absoluteChange !== null;
  const premise = !complete ? "indeterminate"
    : changes.matchedRecordedPayout.absoluteChange! > 0 && changes.estimatedEconomicProfitPerHour.absoluteChange! < 0 ? "supported" : "contradicted";
  const alternativeBasis = complete ? null
    : changes.completeSessionPayout.absoluteChange !== null || changes.payoutPerSessionHour.absoluteChange !== null ? "complete_payout_sessions"
      : changes.recordedPickupPayout.absoluteChange !== null ? "recorded_delivery_payout"
        : changes.drivenMiles.absoluteChange !== null ? "recorded_session_miles" : "unavailable";
  const hasEvidence = [previous, recent].some(({ observed: metrics, recordedPickupPayout }) =>
    [recordedPickupPayout, metrics.knownPayout, metrics.sessionHours, metrics.drivenMiles].some((metric) => metric.value !== null));
  return economicEvidenceSchema.parse({
    ...basis, scenario: "profitability_diagnosis", kind: "baseline", scope, evidenceId: ids.id(),
    availability: availability(hasEvidence ? 1 : null, Number(!complete)),
    limitations: economicLimitations.values, recent, previous, comparison: { premise, alternativeBasis, changes },
    chart: { series: [
      series("recorded_payout", matched.map((row) => row.recordedPayout)),
      series("economic_profit", matched.map((row) => row.estimatedEconomicProfit)),
      series("economic_profit_per_hour", matched.map((row) => row.estimatedEconomicProfitPerHour)),
      series("complete_session_payout", observed.map((row) => row.completeSessionPayout)),
      series("recorded_pickup_payout", [previous.recordedPickupPayout, recent.recordedPickupPayout]),
      series("payout_per_session_hour", observed.map((row) => row.payoutPerSessionHour)),
      series("driven_miles", observed.map((row) => row.drivenMiles))
    ] }
  });
}

function strategyRows(selection: SessionSelection, profile: VehicleEconomicsProfile | null, ids: EvidenceIds) {
  const { rows } = calculateEconomicObservations(selection, profile);
  return strategyGroups.map((strategy) => {
    const group = rows.filter((row) => row.strategy === strategy);
    const sessionCount = selection.records.filter(({ session }) => (session.strategy ?? "unclassified") === strategy).length;
    const { observed, matchedEconomics } = economics(group, sessionCount, ids);
    return { strategy, sessionCount, observed, matchedEconomics };
  });
}

type StrategyRows = ReturnType<typeof strategyRows>;
function strategyEvidence(recent: StrategyRows, previous: StrategyRows, ids: EvidenceIds) {
  const rows = [...previous, ...recent];
  const metrics = rows.map((row) => row.matchedEconomics.estimatedEconomicProfitPerHour);
  return {
    ...basis, kind: "strategy_comparison", recent, evidenceId: ids.id(),
    availability: availability(rows.some((row) => row.observed.sessionHours.value !== null) ? 1 : null, metrics.reduce((total, metric) => total + metric.excludedCount, 0)),
    limitations: strategyLimitations.values, chart: { series: [series("strategy_profit_per_hour", metrics)] }
  };
}

export function buildEconomicStrategyEvidence(scope: EconomicScope, current: SessionSelection, previousSelection: SessionSelection,
  profile: VehicleEconomicsProfile | null, ids: EvidenceIds) {
  const recent = strategyRows(current, profile, ids);
  const previous = strategyRows(previousSelection, profile, ids);
  return economicStrategyEvidenceSchema.parse({ ...strategyEvidence(recent, previous, ids), scenario: "profitability_diagnosis", scope, previous });
}

function strategyDayparts(selection: SessionSelection, scope: Interval, ids: EvidenceIds) {
  const classified = classifyOperatingSessions(selection, scope);
  return {
    operatingDays: "monday_friday",
    cohort: "whole_sessions_with_complete_linked_payout_and_recorded_mileage",
    excludedPeriodBoundarySessionCount: selection.excludedBoundaryCrossingCount,
    strategies: strategyGroups.map((strategy) => {
      const group = classified.filter(({ session }) => (session.strategy ?? "unclassified") === strategy);
      return {
        strategy,
        wholeSessionCount: group.length,
        outsideOperatingWindowCount: group.filter((row) => !row.overlapping.size).length,
        crossingOperatingWindowCount: group.filter((row) => !row.wholeWindow && row.overlapping.size).length,
        invalidDurationCount: selection.invalidSessions.filter((session) => (session.strategy ?? "unclassified") === strategy).length,
        windows: windows.map((definition) => {
          const observed = group.filter((row) => row.wholeWindow === definition.window);
          const intact = observed.filter(hasIntactLinks);
          const paid = intact.flatMap(({ session, linked }) => {
            const known = payouts(linked);
            if (!known.length || known.length !== linked.length) return [];
            return [{ session, payout: recordedMoney(known)! }];
          });
          const eligible = paid.filter(({ session }) => nonnegative(session.totalDrivenMiles));
          const amount = totalMoney(eligible.map(({ payout }) => payout));
          const milliseconds = eligible.reduce((total, { session }) =>
            total + BigInt(session.endedAt.getTime() - session.startedAt.getTime()), 0n);
          const count = eligible.length;
          return {
            ...operatingWindowLabel(definition), evidenceId: ids.id(),
            sessionObservationCount: observed.length, eligibleSessionCount: count, excludedSessionCount: observed.length - count,
            exclusions: {
              incompleteAssociationCount: observed.length - intact.length,
              incompleteLinkedPayoutCount: intact.length - paid.length,
              missingOrInvalidMileageCount: paid.length - count
            },
            recordedPayout: ids.metric("USD", usd(amount), count, observed.length),
            sessionHours: ids.metric("hours", count ? Number(milliseconds) / 3_600_000 : null, count, observed.length),
            drivenMiles: ids.metric("miles", sum(eligible.map(({ session }) => session.totalDrivenMiles!)), count, observed.length),
            payoutPerSessionHour: ids.metric("USD/hour", hourly(amount, milliseconds), count, observed.length)
          };
        })
      };
    })
  };
}

export function buildGeographicStrategyEvidence(scope: GeographicScope, current: SessionSelection,
  profile: VehicleEconomicsProfile | null, ids: EvidenceIds) {
  const aggregate = strategyEvidence(strategyRows(current, profile, ids), [], ids);
  const recentByDaypart = strategyDayparts(current, scope.recent, ids);
  const rates = recentByDaypart.strategies.flatMap((row) => row.windows.map((window) => window.payoutPerSessionHour));
  return geographicStrategyEvidenceSchema.parse({
    ...aggregate, scenario: "localized_delivery_strategy", scope, limitations: geographicStrategyLimitations.values, recentByDaypart,
    chart: { series: [...aggregate.chart.series, series("strategy_daypart_payout_per_hour", rates)] }
  });
}
