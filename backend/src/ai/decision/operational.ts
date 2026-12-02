import { z } from "zod";
import { deliveryPlatformSchema } from "../../model.js";
import { offerCountSchema } from "../../sessionModel.js";
import { availability, availabilitySchema, chartSchema, countSchema, evidenceIdSchema, limitations, metricSchema, nonnegative, ratio, series, sum, sumMoney, version, type EvidenceIds } from "./evidence.js";
import type { SessionSelection } from "./observations.js";
import { classifyOperatingSessions, operatingHoursShape, operatingSlots, windows, windowSchema } from "./dayparts.js";
import { operationalScopeSchema } from "./scope.js";

const offerObservations = {
  recordedOffers: metricSchema("offers"),
  zeroOfferObservationCount: countSchema,
  unknownOfferObservationCount: countSchema
};
const operationalLimitations = limitations("sample", "offers", "exposure", "operationalLinks", "crossover");
const baseSchema = z.strictObject({
  version: z.literal(version),
  scenario: z.literal("platform_time_allocation"),
  evidenceId: evidenceIdSchema,
  scope: operationalScopeSchema,
  availability: availabilitySchema,
  limitations: operationalLimitations.schema,
  chart: chartSchema
});
export const operationalEvidenceSchema = baseSchema.extend({
  kind: z.literal("baseline"),
  coverage: z.strictObject({
    wholeSessionCount: countSchema,
    workingWindowSessionCount: countSchema,
    excludedPeriodBoundarySessionCount: countSchema,
    excludedInvalidSessionCount: countSchema,
    excludedWindowBoundarySessionCount: countSchema,
    excludedOutsideWindowSessionCount: countSchema,
    excludedPendingSessionCount: countSchema
  }),
  platformExposure: z.literal("unavailable"),
  windows: z.array(z.strictObject({
    window: windowSchema,
    ...operatingHoursShape,
    eligibleSessionCount: countSchema,
    excludedSessionCount: countSchema,
    emptySessionCount: countSchema,
    mixedPlatformSessionCount: countSchema,
    unknownPlatformDeliveryCount: countSchema,
    excludedOutOfSessionDeliveryCount: countSchema,
    pairedOfferObservationCount: countSchema,
    platforms: z.array(z.strictObject({
      platform: deliveryPlatformSchema,
      ...offerObservations,
      completedDeliveries: metricSchema("deliveries"),
      knownPayout: metricSchema("USD"),
      zeroPayoutObservationCount: countSchema,
      unknownPayoutObservationCount: countSchema,
      payoutPerEligibleDelivery: metricSchema("USD/delivery")
    })).length(2)
  })).length(2),
  crossover: z.array(z.strictObject({
    date: z.iso.date(),
    window: windowSchema,
    ...operatingHoursShape,
    primaryPlatform: deliveryPlatformSchema
  })).length(10)
});
export const pairedOffersEvidenceSchema = baseSchema.extend({
  kind: z.literal("paired_offers"),
  windows: z.array(z.strictObject({
    window: windowSchema,
    eligibleSessionCount: countSchema,
    excludedSessionCount: countSchema,
    pairedObservationCount: countSchema,
    platforms: z.array(z.strictObject({
      platform: deliveryPlatformSchema,
      recordedOffers: metricSchema("offers"),
      zeroOfferObservationCount: countSchema
    })).length(2)
  })).length(2)
});

function offers(values: (number | undefined)[], totalCount: number, ids: EvidenceIds) {
  const known = values.filter((value): value is number => offerCountSchema.safeParse(value).success);
  const total = sum(known);
  return {
    recordedOffers: ids.metric("offers", Number.isSafeInteger(total) ? total : null, known.length, totalCount),
    zeroOfferObservationCount: known.filter((count) => count === 0).length
  };
}
const platforms = deliveryPlatformSchema.options;
type Scope = z.infer<typeof operationalScopeSchema>;

export function buildOperationalEvidence(scope: Scope, selection: SessionSelection, ids: EvidenceIds) {
  const classified = classifyOperatingSessions(selection, scope.recent);
  const base = { scope, version, scenario: "platform_time_allocation", limitations: operationalLimitations.values } as const;
  const observations = windows.map(({ window, startLocal, endLocal }) => {
    const eligible = classified.filter((row) => row.wholeWindow === window && !row.pending);
    const excludedSessionCount = classified.filter((row) => row.overlapping.has(window)).length - eligible.length;
    const deliveries = eligible.flatMap((row) => row.inSession);
    const unknownPlatformDeliveryCount = deliveries.filter((row) => !deliveryPlatformSchema.safeParse(row.platform).success).length;
    const counts = eligible.map(({ session }) => session.tripsOfferedByPlatform);
    const paired = counts.filter((row) => platforms.every((platform) => offerCountSchema.safeParse(row?.[platform]).success));
    const totalSessions = eligible.length + excludedSessionCount;
    return {
      baseline: {
        window, startLocal, endLocal, eligibleSessionCount: eligible.length, excludedSessionCount,
        emptySessionCount: eligible.filter((row) => row.linked.length === 0).length,
        mixedPlatformSessionCount: eligible.filter(({ inSession }) => platforms.every((platform) => inSession.some((row) => row.platform === platform))).length,
        unknownPlatformDeliveryCount,
        excludedOutOfSessionDeliveryCount: eligible.reduce((count, row) => count + row.linked.length - row.inSession.length, 0),
        pairedOfferObservationCount: paired.length,
        platforms: platforms.map((platform) => {
          const offer = offers(counts.map((row) => row?.[platform]), totalSessions, ids);
          const completed = deliveries.filter((delivery) => delivery.platform === platform);
          const payouts = completed.flatMap((delivery) => nonnegative(delivery.payout) ? [delivery.payout] : []);
          const payout = sumMoney(payouts);
          return {
            platform, ...offer, unknownOfferObservationCount: eligible.length - offer.recordedOffers.sampleCount,
            completedDeliveries: ids.metric("deliveries", eligible.length ? completed.length : null,
              completed.length, completed.length + unknownPlatformDeliveryCount),
            knownPayout: ids.metric("USD", payout, payouts.length, completed.length),
            zeroPayoutObservationCount: payouts.filter((amount) => amount === 0).length,
            unknownPayoutObservationCount: completed.length - payouts.length,
            payoutPerEligibleDelivery: ids.metric("USD/delivery", ratio(payout, payouts.length), payouts.length, completed.length)
          };
        })
      },
      paired: {
        window, eligibleSessionCount: eligible.length, excludedSessionCount, pairedObservationCount: paired.length,
        platforms: platforms.map((platform) => ({ platform, ...offers(paired.map((row) => row?.[platform]), totalSessions, ids) }))
      }
    };
  });
  const slotsByDay = operatingSlots(scope.targetWeek);
  const crossover = slotsByDay.map(({ date, window, startLocal, endLocal }, index) => ({
    date, window, startLocal, endLocal, primaryPlatform: platforms[(Math.floor(index / 2) + index % 2) % 2]
  }));
  const baselineWindows = observations.map((row) => row.baseline);
  const completed = baselineWindows.flatMap((row) => row.platforms.map((platform) => platform.completedDeliveries));
  const recorded = baselineWindows.flatMap((row) => row.platforms.map((platform) => platform.recordedOffers));
  const payouts = baselineWindows.flatMap((row) => row.platforms.map((platform) => platform.knownPayout));
  const workingWindowSessionCount = baselineWindows.reduce((count, row) => count + row.eligibleSessionCount, 0);
  const baseline = operationalEvidenceSchema.parse({
    ...base, kind: "baseline", evidenceId: ids.id(),
    availability: availability(workingWindowSessionCount || null, recorded.filter((metric) => metric.availability !== "available").length
      + payouts.filter((metric) => metric.availability !== "available").length
      + completed.filter((metric) => metric.availability === "partial").length),
    coverage: {
      wholeSessionCount: selection.records.length,
      workingWindowSessionCount,
      excludedPeriodBoundarySessionCount: selection.excludedBoundaryCrossingCount,
      excludedInvalidSessionCount: selection.invalidSessionCount,
      excludedWindowBoundarySessionCount: classified.filter((row) => !row.wholeWindow && row.overlapping.size).length,
      excludedOutsideWindowSessionCount: classified.filter((row) => !row.overlapping.size).length,
      excludedPendingSessionCount: classified.filter((row) => row.wholeWindow && row.pending).length
    },
    platformExposure: "unavailable",
    windows: baselineWindows,
    crossover,
    chart: { series: [series("recorded_offers", recorded), series("completed_deliveries", completed)] }
  });
  const paired = observations.map((row) => row.paired);
  const pairedMetrics = paired.flatMap((row) => row.platforms.map((platform) => platform.recordedOffers));
  const optional = pairedOffersEvidenceSchema.parse({
    ...base, kind: "paired_offers", evidenceId: ids.id(), windows: paired,
    availability: availability(pairedMetrics.some((metric) => metric.value !== null) ? 1 : null, pairedMetrics.filter((metric) => metric.availability !== "available").length),
    chart: { series: [series("paired_offers", pairedMetrics)] }
  });
  return { baseline, optional };
}
