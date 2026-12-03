import { testMongoUri, TestMongoClient } from "./support/environment.mjs";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import test from "./support/scoped-test.mjs";
import { resolveDecisionScopes, scenarioCatalog, contains } from "../dist/ai/decision/scope.js";
import { createEvidenceIds } from "../dist/ai/decision/evidence.js";
import { selectSessions } from "../dist/ai/decision/observations.js";
import { buildOperationalEvidence, operationalEvidenceSchema } from "../dist/ai/decision/operational.js";
import { buildEconomicEvidence, buildEconomicStrategyEvidence, buildGeographicStrategyEvidence } from "../dist/ai/decision/economics.js";
import { buildGeographicEvidence, geographicEvidenceSchema } from "../dist/ai/decision/geospatial.js";
import { captureDecisionEvidence } from "../dist/ai/decision/snapshot.js";
import { deliveryPatchSchema } from "../dist/model.js";

const idsForFixture = () => createEvidenceIds("00000000-0000-4000-8000-000000000001");
const now = new Date("2026-03-16T07:00:00Z");
const scopes = resolveDecisionScopes(now);
const profile = {
  vehicleName: "2022 Tesla Model Y Long Range", energyCashCostPerMile: 0.1,
  tireReplacementSetCost: 1000, expectedTireSetLifeMiles: 10000, marginalDepreciationCostPerMile: 0.3
};
function session(start, end, fields = {}) {
  return { _id: new ObjectId(), startedAt: new Date(start), endedAt: new Date(end), ...fields };
}
function delivery(pickup, fields = {}) {
  return { _id: new ObjectId(), merchantId: new ObjectId(), pickedUpAt: new Date(pickup), ...fields };
}
function linked(row, payout, fields = {}) {
  return delivery(row.startedAt, { sessionId: row._id, payout, ...fields });
}
function merchant(longitude, latitude) {
  return { _id: new ObjectId(), location: { type: "Point", coordinates: [longitude, latitude] } };
}

test("decision scopes are the three approved scenarios and use half-open LA calendar days across DST", () => {
  assert.deepEqual(Object.keys(scenarioCatalog), ["platform_time_allocation", "profitability_diagnosis", "localized_delivery_strategy"]);
  const q2 = scopes.profitability_diagnosis;
  assert.equal(q2.timeZone, "America/Los_Angeles");
  assert.equal(q2.category, "all");
  assert.deepEqual(q2.recent, {
    startDate: "2026-02-16", endDateExclusive: "2026-03-16",
    start: "2026-02-16T08:00:00.000Z", endExclusive: "2026-03-16T07:00:00.000Z"
  });
  assert.equal(Date.parse(q2.recent.endExclusive) - Date.parse(q2.recent.start), 671 * 3600000);
  assert.equal(q2.previous.startDate, "2026-01-19");
  assert.equal(q2.previous.endExclusive, q2.recent.start);
  assert.equal(Date.parse(q2.previous.endExclusive) - Date.parse(q2.previous.start), 672 * 3600000);
  for (const scope of Object.values(scopes)) assert.deepEqual(scope.recent, q2.recent);
  assert.equal(contains(new Date("2026-02-16T07:59:59.999Z"), q2.recent), false);
  assert.equal(contains(new Date(q2.recent.start), q2.recent), true);
  assert.equal(contains(new Date(q2.recent.start), q2.previous), false);
  assert.equal(contains(new Date(now.getTime() - 1), q2.recent), true);
  assert.equal(contains(now, q2.recent), false);
  const before = resolveDecisionScopes(new Date(now.getTime() - 1)).platform_time_allocation;
  assert.equal(before.recent.endDateExclusive, "2026-03-15");
  assert.equal(before.targetWeek.startDate, "2026-03-16");
  assert.equal(scopes.platform_time_allocation.targetWeek.startDate, "2026-03-23");
  assert.equal(scopes.platform_time_allocation.targetWeek.endDateExclusive, "2026-03-28");
  const fall = resolveDecisionScopes(new Date("2026-11-03T07:59:59Z")).localized_delivery_strategy.recent;
  assert.equal(fall.endDateExclusive, "2026-11-02");
  assert.equal(Date.parse(fall.endExclusive) - Date.parse(fall.start), 673 * 3600000);
});

test("operating windows preserve missing and zero offers, paired samples and explicit platform attribution", () => {
  const first = session("2026-03-09T18:00:00Z", "2026-03-09T19:30:00Z", { tripsOfferedByPlatform: { uber_eats: 0, doordash: 6 } });
  const second = session("2026-03-10T18:00:00Z", "2026-03-10T19:00:00Z", { tripsOfferedByPlatform: { doordash: 4 } });
  const third = session("2026-03-11T18:00:00Z", "2026-03-11T19:00:00Z", { tripsOfferedByPlatform: { uber_eats: 3 } });
  const dinner = session("2026-03-10T23:00:00Z", "2026-03-11T00:30:00Z");
  const pending = session("2026-03-12T18:00:00Z", "2026-03-12T19:30:00Z", { associationIntegrity: "pending", tripsOfferedByPlatform: { uber_eats: 100 } });
  const crossesWindow = session("2026-03-13T18:00:00Z", "2026-03-13T19:30:00.001Z", { tripsOfferedByPlatform: { uber_eats: 100 } });
  const crossesPeriod = session("2026-02-16T07:59:59.999Z", "2026-02-16T19:00:00Z");
  const saturday = session("2026-03-14T18:00:00Z", "2026-03-14T19:30:00Z");
  // Same operating window before DST is one hour later in UTC.
  const winter = session("2026-03-02T19:00:00Z", "2026-03-02T20:30:00Z", { tripsOfferedByPlatform: { doordash: 0 } });
  const invalid = session("2026-03-03T19:00:00Z", "2026-03-03T19:00:00Z");
  const scope = scopes.platform_time_allocation;
  const selected = selectSessions([first, second, third, dinner, pending, crossesWindow, crossesPeriod, saturday, winter, invalid], [
    linked(first, 0, { platform: "uber_eats" }), linked(first, 20, { platform: "uber_eats" }),
    linked(first, undefined, { platform: "uber_eats" }), linked(first, 8, { platform: "doordash" }),
    linked(first, 999), linked(second, 999, { platform: "historical_unrecognized" }),
    linked(second, 999, { platform: "uber_eats", pickedUpAt: second.endedAt }),
    linked(pending, 999, { platform: "uber_eats" })
  ], scope.recent);
  const { baseline, optional } = buildOperationalEvidence(scope, selected, idsForFixture());
  assert.deepEqual(baseline.coverage, {
    wholeSessionCount: 8, workingWindowSessionCount: 5, excludedPeriodBoundarySessionCount: 1,
    excludedInvalidSessionCount: 1, excludedWindowBoundarySessionCount: 1, excludedOutsideWindowSessionCount: 1, excludedPendingSessionCount: 1
  });
  const [lunch, evening] = baseline.windows;
  const [uber, door] = lunch.platforms;
  assert.equal(lunch.emptySessionCount, 2);
  assert.equal(lunch.mixedPlatformSessionCount, 1);
  assert.equal(lunch.unknownPlatformDeliveryCount, 2);
  assert.equal(lunch.excludedOutOfSessionDeliveryCount, 1);
  assert.equal(uber.recordedOffers.value, 3);
  assert.equal(uber.recordedOffers.sampleCount, 2);
  assert.equal(uber.recordedOffers.excludedCount, 4);
  assert.equal(uber.unknownOfferObservationCount, 2);
  assert.equal(uber.zeroOfferObservationCount, 1);
  assert.equal(door.recordedOffers.value, 10);
  assert.equal(door.zeroOfferObservationCount, 1);
  assert.equal(uber.completedDeliveries.value, 3);
  assert.equal(uber.knownPayout.value, 20);
  assert.equal(uber.zeroPayoutObservationCount, 1);
  assert.equal(uber.unknownPayoutObservationCount, 1);
  assert.equal(uber.payoutPerEligibleDelivery.value, 10);
  assert.equal(uber.payoutPerEligibleDelivery.excludedCount, 1);
  assert.equal(evening.platforms[0].recordedOffers.value, null);
  assert.equal(evening.platforms[0].knownPayout.value, null);
  assert.equal(baseline.platformExposure, "unavailable");
  assert.equal(lunch.pairedOfferObservationCount, 1);
  assert.deepEqual(optional.windows[0].platforms.map((row) => row.recordedOffers.value), [0, 6]);
  assert.equal(optional.windows[1].pairedObservationCount, 0);
  assert.equal(baseline.crossover.filter((slot) => slot.primaryPlatform === "uber_eats").length, 5);
  assert.equal(baseline.crossover.filter((slot) => slot.window === "lunch" && slot.primaryPlatform === "uber_eats").length, 3);
  for (let i = 0; i < 10; i += 2) {
    assert.equal(baseline.crossover[i].date, baseline.crossover[i + 1].date);
    assert.notEqual(baseline.crossover[i].primaryPlatform, baseline.crossover[i + 1].primaryPlatform);
  }
  assert.deepEqual(baseline.chart.series[0].points[0], { evidenceId: uber.recordedOffers.evidenceId, value: 3, unit: "offers" });
  assert.equal(operationalEvidenceSchema.safeParse({ ...baseline, notes: "private" }).success, false);
});

function economicFixture(extraSessions = [], extraDeliveries = [], vehicle = profile, amounts = [10, 30, 25, 35]) {
  const rows = [
    session("2026-02-03T18:00:00Z", "2026-02-03T19:00:00Z", { totalDrivenMiles: 2, strategy: "eastvale_local_only" }),
    session("2026-02-03T20:00:00Z", "2026-02-03T23:00:00Z", { totalDrivenMiles: 18 }),
    session("2026-03-03T18:00:00Z", "2026-03-03T20:00:00Z", { totalDrivenMiles: 30, strategy: "eastvale_local_only" }),
    session("2026-03-03T21:00:00Z", "2026-03-04T01:00:00Z", { totalDrivenMiles: 50, strategy: "eastvale_local_only" }),
    ...extraSessions
  ];
  const deliveries = [...amounts.map((amount, i) => linked(rows[i], amount)), ...extraDeliveries];
  const scope = scopes.profitability_diagnosis;
  const recent = selectSessions(rows, deliveries, scope.recent);
  const previous = selectSessions(rows, deliveries, scope.previous);
  const ids = idsForFixture();
  return { baseline: buildEconomicEvidence(scope, recent, previous, deliveries, vehicle, ids),
    strategies: buildEconomicStrategyEvidence(scope, recent, previous, vehicle, ids) };
}
test("economic periods compare weighted results from matched whole sessions on the current pre-tax cost basis", () => {
  const { baseline, strategies } = economicFixture();
  assert.equal(baseline.profitBasis, "pre_tax_excluding_unallocated_prop22");
  assert.equal(baseline.costBasis, "current_profile");
  assert.equal(baseline.availability, "available");
  assert.equal(baseline.comparison.premise, "supported");
  assert.equal(baseline.comparison.alternativeBasis, null);
  assert.equal(baseline.previous.matchedEconomics.recordedPayout.value, 40);
  assert.equal(baseline.recent.matchedEconomics.recordedPayout.value, 60);
  assert.equal(baseline.recent.matchedEconomics.sessionHours.value, 6);
  assert.equal(baseline.recent.matchedEconomics.drivenMiles.value, 80);
  assert.equal(baseline.recent.matchedEconomics.vehicleCosts.energy.value, 8);
  assert.equal(baseline.recent.matchedEconomics.vehicleCosts.tireWear.value, 8);
  assert.equal(baseline.recent.matchedEconomics.vehicleCosts.depreciation.value, 24);
  assert.equal(baseline.recent.matchedEconomics.estimatedEconomicProfit.value, 20);
  assert.equal(baseline.recent.matchedEconomics.estimatedEconomicProfitPerHour.value, 20 / 6);
  assert.equal(baseline.previous.matchedEconomics.estimatedEconomicProfitPerHour.value, 30 / 4);
  assert.equal(baseline.comparison.changes.estimatedEconomicProfit.absoluteChange, -10);
  assert.equal(baseline.comparison.changes.matchedRecordedPayout.percentageChange, 50);
  const local = strategies.recent.find((row) => row.strategy === "eastvale_local_only");
  assert.equal(local.matchedEconomics.estimatedEconomicProfitPerHour.value, 20 / 6);
  assert.equal(strategies.previous.find((row) => row.strategy === "unclassified").sessionCount, 1);
  assert.equal(economicFixture([], [], profile, [10, 30, 100, 100]).baseline.comparison.premise, "contradicted");
});

test("economic coverage exposes missing payouts, incomplete costs and structurally excluded sessions", () => {
  const partial = session("2026-03-05T18:00:00Z", "2026-03-05T19:00:00Z", { totalDrivenMiles: 500 });
  const empty = session("2026-03-06T18:00:00Z", "2026-03-06T19:00:00Z");
  const pending = session("2026-03-07T18:00:00Z", "2026-03-07T19:00:00Z", { associationIntegrity: "pending" });
  const badLink = session("2026-03-08T18:00:00Z", "2026-03-08T19:00:00Z");
  const boundary = session("2026-02-16T07:59:59Z", "2026-02-16T11:00:00Z");
  const { baseline } = economicFixture([partial, pending, badLink, empty, boundary], [
    linked(partial, 999), linked(partial, undefined), linked(pending, 500),
    linked(badLink, 500, { pickedUpAt: new Date("2026-01-01T00:00:00Z") })
  ]);
  assert.equal(baseline.previous.coverage.matchedEconomicSessionCount, 2);
  assert.equal(baseline.recent.coverage.excludedBoundarySessionCount, 1);
  assert.equal(baseline.recent.coverage.excludedPendingSessionCount, 1);
  assert.equal(baseline.recent.coverage.excludedSessionWithOutOfIntervalPickupCount, 1);
  assert.equal(baseline.recent.coverage.pickupsOutsideEligibleSessions, 1);
  assert.equal(baseline.recent.coverage.emptySessionCount, 1);
  assert.equal(baseline.recent.coverage.sessionsWithMissingPayoutCount, 1);
  assert.equal(baseline.recent.coverage.matchedEconomicSessionCount, 2);
  assert.equal(baseline.recent.matchedEconomics.recordedPayout.excludedCount, 4);
  assert.equal(baseline.recent.matchedEconomics.recordedPayout.value, 60);
  assert.equal(baseline.recent.matchedEconomics.drivenMiles.value, 80);
  assert.equal(baseline.recent.observed.knownPayout.value, 1059);
  assert.equal(baseline.recent.observed.payoutPerSessionHour.value, 10);
  assert.equal(baseline.comparison.premise, "indeterminate");
  assert.equal(baseline.comparison.alternativeBasis, "complete_payout_sessions");

  const costsMissing = economicFixture([], [], { ...profile, marginalDepreciationCostPerMile: undefined }).baseline;
  assert.equal(costsMissing.recent.observed.vehicleCosts.energy.value, 8);
  assert.equal(costsMissing.recent.observed.vehicleCosts.depreciation.value, null);
  assert.equal(costsMissing.recent.matchedEconomics.estimatedEconomicProfit.value, null);
  assert.equal(costsMissing.recent.coverage.sessionsWithIncompleteCostCount, 2);
  assert.equal(costsMissing.comparison.alternativeBasis, "complete_payout_sessions");
  assert.equal(economicFixture([], [], null, [undefined, undefined, undefined, undefined]).baseline.comparison.alternativeBasis, "recorded_session_miles");
});

test("economic changes safely handle negative profit, zero baselines, zero mileage and empty periods", () => {
  const { baseline } = economicFixture([], [], profile, [0, 0, 0, 1]);
  assert.equal(baseline.previous.matchedEconomics.recordedPayout.value, 0);
  assert.equal(baseline.recent.matchedEconomics.estimatedEconomicProfit.value, -39);
  assert.equal(baseline.comparison.premise, "supported");
  assert.equal(baseline.comparison.changes.estimatedEconomicProfit.absoluteChange, -29);
  assert.equal(baseline.comparison.changes.estimatedEconomicProfit.percentageChange, null);
  assert.equal(baseline.comparison.changes.matchedRecordedPayout.percentageChange, null);
  const empty = selectSessions([], [], scopes.profitability_diagnosis.recent);
  const zero = session("2026-03-03T18:00:00Z", "2026-03-03T19:00:00Z", { totalDrivenMiles: 0 });
  const deliveries = [linked(zero, 0)];
  const current = selectSessions([zero], deliveries, scopes.profitability_diagnosis.recent);
  const evidence = buildEconomicEvidence(scopes.profitability_diagnosis, current, empty, deliveries, profile, idsForFixture());
  assert.equal(evidence.recent.observed.payoutPerSessionMile.value, null);
  assert.equal(evidence.recent.matchedEconomics.estimatedEconomicProfit.value, 0);
  assert.equal(evidence.comparison.alternativeBasis, "unavailable");
  assert.equal(evidence.comparison.changes.estimatedEconomicProfit.absoluteChange, null);
  assert.equal(buildEconomicEvidence(scopes.profitability_diagnosis, empty, empty, [], null, idsForFixture()).availability, "unavailable");
  const unlinked = [delivery("2026-02-01T08:00:00Z", { payout: 0 }), delivery("2026-03-01T08:00:00Z", { payout: 10 })];
  const fallback = buildEconomicEvidence(scopes.profitability_diagnosis, empty, empty, unlinked, null, idsForFixture());
  assert.equal(fallback.comparison.premise, "indeterminate");
  assert.equal(fallback.comparison.alternativeBasis, "recorded_delivery_payout");
  assert.equal(fallback.comparison.changes.recordedPickupPayout.absoluteChange, 10);
});

test("pickup grid groups only public merchant points, ranks comparable cells with weighted rates and resolves ties", () => {
  const a = merchant(-0.02, 1.14);
  const b = merchant(-0.04, 1.14);
  const insufficient = merchant(-0.06, 1.14);
  const invalid = merchant(181, 0);
  const missing = { _id: new ObjectId() };
  const ts = "2026-03-03T18:00:00Z";
  const observed = (store, amount, distanceMiles) => delivery(ts, { merchantId: store._id, payout: amount, distanceMiles });
  const rows = [
    observed(a, 10, 1), observed(a, 0, 1), observed(a, 30, 8),
    observed(b, 8, 1), observed(b, 12, 4), observed(b, 20, 5),
    observed(insufficient, 100, 1), observed(insufficient, 100, 0), observed(insufficient, undefined, 1),
    observed(missing, 1000, 1), observed(invalid, 1000, 1), observed({ _id: new ObjectId() }, 1000, 1),
    delivery(now, { merchantId: a._id, payout: 1000, distanceMiles: 1 })
  ];
  const stores = [a, b, insufficient, missing, invalid];
  const geo = (deliveryRows, merchantRows, minimum = 3) => buildGeographicEvidence(
    scopes.localized_delivery_strategy, deliveryRows, merchantRows, minimum, idsForFixture()
  );
  const { baseline, browserMap } = geo(rows, stores);
  assert.deepEqual(geo([...rows].reverse(), [...stores].reverse()), { baseline, browserMap });
  assert.equal(baseline.availability, "partial");
  assert.deepEqual(baseline.coverage, {
    recordedPickupCount: 12, mappedPickupCount: 9, missingMerchantCoordinatesCount: 2,
    invalidMerchantCoordinatesCount: 1, eligibleObservationCount: 7, excludedObservationCount: 5,
    totalClusterCount: 3, comparableClusterCount: 2, omittedClusterCount: 0
  });
  assert.deepEqual(browserMap.clusters.map((row) => row.cellId), ["grid:-1:57", "grid:-2:57", "grid:-3:57"]);
  assert.deepEqual(baseline.clusters.map((row) => row.eligibleForComparison), [true, true, false]);
  assert.deepEqual(baseline.clusters.map((row) => row.payoutPerRecordedMile.value), [4, 4, 100]);
  assert.equal(baseline.clusters[2].eligiblePayout.excludedCount, 2);
  assert.equal(baseline.clusters[2].recordedPickups.value, 3);
  assert.equal(baseline.chart.series[0].points.length, 2);
  assert.equal(browserMap.clusters[0].evidenceId, baseline.clusters[0].evidenceId);
  assert.deepEqual(browserMap.clusters[0].merchants[0].location, a.location);
  assert.equal(geo(rows, stores, 4).baseline.coverage.comparableClusterCount, 0);
  assert.equal(geo([], stores).baseline.availability, "unavailable");
  assert.equal(geographicEvidenceSchema.safeParse({ ...baseline, clusters: [{ ...baseline.clusters[0], location: a.location }] }).success, false);
});

test("pickup evidence caps clusters and browser map references deterministically", () => {
  const farEdge = merchant(180, 90);
  const sameCell = Array.from({ length: 30 }, () => merchant(-180, -90));
  const otherCells = Array.from({ length: 14 }, (_, index) => merchant(index, 0));
  const stores = [...sameCell, ...otherCells, farEdge];
  const deliveries = stores.map((store) => delivery("2026-03-03T18:00:00Z", { merchantId: store._id, payout: 5, distanceMiles: 1 }));
  const geo = buildGeographicEvidence(scopes.localized_delivery_strategy, deliveries, stores, 3, idsForFixture());
  assert.equal(geo.baseline.coverage.totalClusterCount, 16);
  assert.equal(geo.baseline.coverage.omittedClusterCount, 4);
  assert.equal(geo.baseline.clusters.length, 12);
  assert.equal(geo.browserMap.clusters[0].cellId, "grid:-9000:-4500");
  assert.equal(geo.browserMap.clusters[0].omittedMerchantCount, 5);
  assert.equal(geo.browserMap.clusters[0].merchants.length, 25);
  assert.deepEqual(geo.browserMap.clusters[0].merchants.map((row) => row.merchantId),
    sameCell.map((row) => row._id.toHexString()).sort().slice(0, 25));
  const edge = buildGeographicEvidence(scopes.localized_delivery_strategy, deliveries.slice(-1), [farEdge], 3, idsForFixture());
  assert.equal(edge.browserMap.clusters[0].cellId, "grid:8999:4499");
});

test("snapshot validates inputs and fails closed on cancellation or a capture exceeding the record bound", async () => {
  const never = () => assert.fail("Database read should not run");
  const db = { collection: never };
  await assert.rejects(captureDecisionEvidence(db, never, "invalid", now), { code: "invalid_tool_arguments" });
  await assert.rejects(captureDecisionEvidence(db, never, "localized_delivery_strategy", now, undefined, { minimumClusterObservations: 2 }));
  await assert.rejects(captureDecisionEvidence(db, never, "platform_time_allocation", now, AbortSignal.abort()), { code: "timeout_or_cancelled" });
  const controller = new AbortController();
  await assert.rejects(captureDecisionEvidence(db, (read) => {
    controller.abort();
    return read();
  }, "platform_time_allocation", now, controller.signal), { code: "timeout_or_cancelled" });
  let reads = 0;
  const cursor = {
    sort() { return this; },
    limit(value) { assert.equal(value, 10001); return this; },
    async toArray() { return Array(10001).fill(null); }
  };
  const tooMany = {
    collection(name) {
      reads++;
      assert.equal(name, "deliverySessions");
      return { find: () => cursor };
    }
  };
  await assert.rejects(captureDecisionEvidence(tooMany, (read) => read(), "platform_time_allocation", now), { code: "decision_evidence_limit" });
  assert.equal(reads, 1);
  const duringQuery = new AbortController();
  const cancellingDb = { collection: () => ({ find: (_filter, options) => {
    assert.equal(options.signal, duringQuery.signal);
    duringQuery.abort();
    return { ...cursor, async toArray() { throw duringQuery.signal.reason; } };
  } }) };
  await assert.rejects(captureDecisionEvidence(cancellingDb, (read) => read(), "platform_time_allocation", now, duringQuery.signal),
    { code: "timeout_or_cancelled" });
});

test.integration("coordinated decision snapshots use isolated records and keep optional evidence, charts and browser maps consistent", async () => {
  const client = new TestMongoClient(testMongoUri);
  const db = client.db("decision_snapshot_test_" + new ObjectId().toHexString());
  const privateLocation = { type: "Point", coordinates: [5.4321, 9.8765] };
  const publicMerchant = { ...merchant(-117.561, 33.992), name: "PUBLIC_TEST_STORE", category: "grocery", publicAddress: "PUBLIC_TEST_ADDRESS" };
  const current = session("2026-03-09T18:00:00Z", "2026-03-09T19:30:00Z", {
    totalDrivenMiles: 10, strategy: "eastvale_local_only", tripsOfferedByPlatform: { uber_eats: 5, doordash: 0 }, notes: "PRIVATE_SESSION"
  });
  const previous = session("2026-02-11T19:00:00Z", "2026-02-11T20:30:00Z", { totalDrivenMiles: 4 });
  const estimate = { method: "Synthetic evidence" };
  const reconstructed = session("2026-03-10T18:00:00Z", "2026-03-10T19:30:00Z", {
    totalDrivenMiles: 200, strategy: "eastvale_local_only", tripsOfferedByPlatform: { uber_eats: 100, doordash: 90 },
    reconstruction: { runId: "synthetic-run", methodVersion: "fixture-v1", manifestRef: "synthetic-freeze",
      estimatedFields: { startedAt: estimate, endedAt: estimate, deliveryIds: estimate, totalDrivenMiles: { ...estimate, lowMiles: 199, highMiles: 201 } } }
  });
  const makePickup = (row, payout, platform) => linked(row, payout, {
    merchantId: publicMerchant._id, distanceMiles: 2, platform, destinationLocation: privateLocation, notes: "PRIVATE_DELIVERY"
  });
  let captures = 0;
  let held = false;
  let dbAccessible = true;
  const coordinatedDb = {
    collection(name) {
      assert.ok(held && dbAccessible, "An optional evidence read attempted a database query");
      assert.ok(["merchants", "deliverySessions", "deliveries", "vehicleEconomics"].includes(name));
      return db.collection(name);
    }
  };
  const coordinator = async (read) => {
    assert.equal(held, false);
    held = true;
    captures++;
    try { return await read(); }
    finally { held = false; }
  };
  try {
    await db.collection("merchants").insertOne(publicMerchant);
    await db.collection("deliverySessions").insertMany([current, previous, reconstructed]);
    await db.collection("deliveries").insertMany([
      makePickup(current, 8, "uber_eats"), makePickup(current, 0, "doordash"), makePickup(current, 10, "doordash"),
      makePickup(previous, 24, "uber_eats"), makePickup(reconstructed, 99, "uber_eats"),
      delivery(now, { merchantId: publicMerchant._id, payout: 9000 })
    ]);
    await db.collection("vehicleEconomics").insertOne({ _id: "primary", ...profile });
    await db.collection("earningsAdjustments").insertOne({ type: "prop22_guarantee", paymentDate: "2026-03-09", amount: 1000 });
    const q1 = await captureDecisionEvidence(coordinatedDb, coordinator, "platform_time_allocation", now);
    const q2 = await captureDecisionEvidence(coordinatedDb, coordinator, "profitability_diagnosis", now);
    const q3 = await captureDecisionEvidence(coordinatedDb, coordinator, "localized_delivery_strategy", now);
    assert.equal(captures, 3);
    assert.equal(held, false);
    assert.equal(new Set([q1, q2, q3].map((snapshot) => snapshot.provider.baseline.evidenceId.split(":")[0])).size, 3);
    assert.equal(q1.browserMap, null);
    assert.equal(q1.provider.baseline.coverage.wholeSessionCount, 1);
    assert.equal(q2.provider.baseline.recent.matchedEconomics.estimatedEconomicProfit.value, 13);
    assert.equal(q2.provider.baseline.recent.matchedEconomics.sessionHours.value, 1.5);
    assert.equal(q2.provider.baseline.recent.matchedEconomics.drivenMiles.value, 10);
    assert.equal(q2.provider.baseline.recent.recordedPickupPayout.value, 117);
    assert.equal(q2.provider.baseline.recent.coverage.pickupsOutsideEligibleSessions, 1);
    assert.equal(q2.provider.baseline.previous.matchedEconomics.recordedPayout.value, 24);
    assert.equal(q3.provider.baseline.clusters[0].eligiblePayout.value, 117);
    assert.equal(q3.provider.baseline.coverage.recordedPickupCount, 4);
    assert.equal(q3.browserMap.clusters[0].merchants[0].merchantId, publicMerchant._id.toHexString());
    assert.deepEqual(q3.browserMap.clusters[0].merchants[0].location, publicMerchant.location);

    await db.collection("deliveries").updateMany({ sessionId: current._id }, { $set: { payout: 999 } });
    await db.collection("merchants").updateOne({ _id: publicMerchant._id }, { $set: { location: { type: "Point", coordinates: [0, 0] } } });
    dbAccessible = false;
    const paired = q1.provider.readOptionalEvidence("paired_offers");
    const strategies = q2.provider.readOptionalEvidence("strategy_comparison", {});
    const localStrategies = q3.provider.readOptionalEvidence("strategy_comparison");
    assert.equal(paired.windows[0].platforms[0].recordedOffers.value, 5);
    assert.equal(strategies.recent.find((row) => row.strategy === "eastvale_local_only").matchedEconomics.recordedPayout.value, 18);
    assert.equal(localStrategies.recent.find((row) => row.strategy === "eastvale_local_only").matchedEconomics.recordedPayout.value, 18);
    const [lunch] = localStrategies.recentByDaypart.strategies.find((row) => row.strategy === "eastvale_local_only").windows;
    assert.deepEqual(localStrategies.scope, q3.provider.baseline.scope);
    assert.equal(lunch.recordedPayout.value, 18);
    assert.equal(lunch.payoutPerSessionHour.value, 12);
    assert.ok(localStrategies.chart.series.find((row) => row.key === "strategy_daypart_payout_per_hour").points
      .some((entry) => entry.evidenceId === lunch.payoutPerSessionHour.evidenceId && entry.value === 12));
    const [point] = q3.provider.baseline.chart.series[0].points;
    assert.equal(point.value, 117 / 8);
    assert.equal(point.evidenceId, q3.provider.baseline.clusters[0].payoutPerRecordedMile.evidenceId);
    assert.throws(() => q3.provider.readOptionalEvidence("paired_offers"), { code: "unknown_tool" });
    assert.throws(() => q3.provider.readOptionalEvidence("strategy_comparison", { filter: {} }), { code: "invalid_tool_arguments" });
    assert.throws(() => q3.provider.readOptionalEvidence("strategy_comparison", {}, AbortSignal.abort()), { code: "timeout_or_cancelled" });
    assert.equal(q3.provider.readOptionalEvidence("strategy_comparison"), localStrategies);
    assert.throws(() => { localStrategies.recent[0].sessionCount = 100; }, TypeError);
    assert.throws(() => { q3.browserMap.clusters[0].merchants[0].location.coordinates[0] = 0; }, TypeError);
    const providerJson = JSON.stringify([q1.provider, q2.provider, q3.provider, paired, strategies, localStrategies]);
    for (const forbidden of [publicMerchant._id.toHexString(), current._id.toHexString(), "PRIVATE_", "PUBLIC_TEST_",
      "destination", "5.4321", "merchantId", "coordinates", "grid:"]) assert.equal(providerJson.includes(forbidden), false, forbidden);
    assert.equal(captures, 3);
  } finally {
    await db.dropDatabase();
    await client.close();
  }
});

function comparePayouts(previousPayouts, recentPayouts, vehicle = profile) {
  const previous = session("2026-02-03T18:00:00Z", "2026-02-03T19:00:00Z", { totalDrivenMiles: 0 });
  const recent = session("2026-03-03T18:00:00Z", "2026-03-03T20:00:00Z", { totalDrivenMiles: 0 });
  const rows = [previous, recent];
  const pickups = [...previousPayouts.map((payout) => linked(previous, payout)), ...recentPayouts.map((payout) => linked(recent, payout))];
  const scope = scopes.profitability_diagnosis;
  return buildEconomicEvidence(scope, selectSessions(rows, pickups, scope.recent), selectSessions(rows, pickups, scope.previous),
    pickups, vehicle, idsForFixture());
}

test("equal decimal payout totals keep the premise contradicted in either accumulation order", () => {
  for (const recent of [[0.10, 0.20], [0.20, 0.10]]) {
    const data = comparePayouts([0.30], recent);
    assert.equal(data.comparison.changes.matchedRecordedPayout.absoluteChange, 0);
    assert.equal(data.comparison.changes.completeSessionPayout.absoluteChange, 0);
    assert.equal(data.comparison.changes.recordedPickupPayout.absoluteChange, 0);
    assert.equal(data.comparison.changes.estimatedEconomicProfit.absoluteChange, 0);
    assert.ok(data.comparison.changes.estimatedEconomicProfitPerHour.absoluteChange < 0);
    assert.equal(data.comparison.premise, "contradicted");
  }
});

test("economic premise preserves genuine payout changes and uses weighted hourly profit", () => {
  for (const [previous, recent, payoutChange, profitPerHourChange, premise] of [
    [40, 60, 20, -10, "supported"], [40, 100, 60, 10, "contradicted"],
    [40, 30, -10, -25, "contradicted"], [40, 40, 0, -20, "contradicted"],
    [0.30, 0.30000000000000004, 4e-17, -0.14999999999999997, "supported"],
    [0.30000000000000004, 0.30, -4e-17, -0.15000000000000005, "contradicted"]
  ]) {
    const evidence = comparePayouts([previous], [recent]);
    assert.equal(evidence.comparison.changes.matchedRecordedPayout.absoluteChange, payoutChange);
    assert.equal(evidence.comparison.changes.estimatedEconomicProfit.absoluteChange, payoutChange);
    assert.ok(Math.abs(evidence.comparison.changes.estimatedEconomicProfitPerHour.absoluteChange - profitPerHourChange) < 1e-15);
    assert.equal(evidence.comparison.premise, premise);
  }
  const incomplete = comparePayouts([0.30], [0.10, 0.20], { ...profile, marginalDepreciationCostPerMile: undefined });
  assert.equal(incomplete.comparison.premise, "indeterminate");
  assert.equal(incomplete.comparison.changes.completeSessionPayout.absoluteChange, 0);
  assert.equal(incomplete.comparison.changes.estimatedEconomicProfitPerHour.absoluteChange, null);
});

test("decision precision preserves the smallest accepted payout and recognizes equal weighted rates", () => {
  const { payout } = deliveryPatchSchema.parse({ payout: Number.MIN_VALUE });
  const smallest = comparePayouts([0], [payout]);
  assert.equal(smallest.comparison.changes.matchedRecordedPayout.absoluteChange, payout);
  assert.equal(smallest.comparison.changes.matchedRecordedPayout.percentageChange, null);
  const rates = comparePayouts([0.15], [0.10, 0.20]);
  assert.equal(rates.comparison.changes.matchedRecordedPayout.absoluteChange, 0.15);
  assert.equal(rates.comparison.changes.estimatedEconomicProfitPerHour.absoluteChange, 0);
  assert.equal(rates.comparison.changes.payoutPerSessionHour.absoluteChange, 0);
  assert.equal(rates.comparison.premise, "contradicted");
});

test("strategy-by-daypart ranks lunch and dinner independently on matched weighted cohorts", () => {
  const rows = [];
  const deliveries = [];
  function record(strategy, start, end, payout, totalDrivenMiles, extra = {}) {
    const row = session(start, end, { strategy, totalDrivenMiles, ...extra });
    rows.push(row);
    deliveries.push(linked(row, payout));
  }
  const marathon = "wide_area_marathon";
  const local = "eastvale_local_only";
  const home = "home_based_multi_order";
  record(marathon, "2026-03-09T18:00:00Z", "2026-03-09T18:30:00Z", 30, 2);
  record(marathon, "2026-03-10T18:30:00Z", "2026-03-10T19:30:00Z", 30, 4);
  record(marathon, "2026-03-11T23:00:00Z", "2026-03-12T00:30:00Z", 15, 7);
  record(local, "2026-03-12T18:00:00Z", "2026-03-12T19:30:00Z", 30, 5);
  record(local, "2026-03-12T23:00:00Z", "2026-03-13T00:30:00Z", 60, 8);
  record(home, "2026-03-14T18:00:00Z", "2026-03-14T19:30:00Z", 40, 6); // Saturday
  record(home, "2026-03-13T17:59:59.999Z", "2026-03-13T18:30:00Z", 50, 7);
  record(home, "2026-03-13T18:31:00Z", "2026-03-13T19:30:00.001Z", 60, 8);
  record("other", "2026-03-09T18:00:00Z", "2026-03-09T18:30:00Z", undefined, 2);
  record("other", "2026-03-10T18:00:00Z", "2026-03-10T18:30:00Z", 100, undefined);
  record("other", "2026-03-11T18:00:00Z", "2026-03-11T18:30:00Z", 100, 2, { associationIntegrity: "pending" });
  record("other", "2026-03-12T18:00:00Z", "2026-03-12T18:30:00Z", 100, 2, { endedAt: undefined });
  record(undefined, "2026-03-13T18:00:00Z", "2026-03-13T19:00:00Z", 0, 0);
  record(undefined, "2026-03-16T06:59:59Z", "2026-03-16T07:30:00Z", 90, 9);
  const scope = scopes.localized_delivery_strategy;
  const selection = selectSessions(rows, deliveries, scope.recent);
  const result = buildGeographicStrategyEvidence(scope, selection, null, idsForFixture());
  const group = (strategy) => result.recentByDaypart.strategies.find((row) => row.strategy === strategy);
  const rates = (strategy) => group(strategy).windows.map((row) => row.payoutPerSessionHour.value);
  assert.deepEqual(rates(marathon), [40, 10]);
  assert.deepEqual(rates(local), [20, 40]);
  const [lunch] = group(marathon).windows;
  assert.deepEqual([lunch.recordedPayout.value, lunch.sessionHours.value, lunch.drivenMiles.value], [60, 1.5, 6]);
  assert.equal(lunch.eligibleSessionCount, 2);
  assert.equal(group(home).crossingOperatingWindowCount, 2);
  assert.equal(group(home).outsideOperatingWindowCount, 1);
  assert.deepEqual(rates(home), [null, null]);
  assert.equal(group("other").invalidDurationCount, 1);
  const [excluded] = group("other").windows;
  assert.equal(excluded.sessionObservationCount, 3);
  assert.equal(excluded.eligibleSessionCount, 0);
  assert.equal(excluded.excludedSessionCount, 3);
  assert.deepEqual(excluded.exclusions, { incompleteAssociationCount: 1, incompleteLinkedPayoutCount: 1, missingOrInvalidMileageCount: 1 });
  assert.deepEqual([excluded.recordedPayout.value, excluded.sessionHours.value, excluded.drivenMiles.value, excluded.payoutPerSessionHour.value],
    [null, null, null, null]);
  assert.deepEqual(rates("unclassified"), [0, null]);
  assert.equal(result.recentByDaypart.excludedPeriodBoundarySessionCount, 1);
  assert.equal(result.recent.find((row) => row.strategy === home).observed.knownPayout.value, 150);
  assert.equal(result.recent.find((row) => row.strategy === marathon).observed.payoutPerSessionHour.value, 25);
});
