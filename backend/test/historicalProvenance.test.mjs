import { testMongoUri, TestMongoClient } from "./support/environment.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { ObjectId } from "mongodb";
import test from "./support/scoped-test.mjs";
import { createApp } from "../dist/app.js";
import { ensureIndexes } from "../dist/db.js";
import { reconstructedSessionInputSchema } from "../dist/sessionModel.js";
import { historicalSettlementScenarioSchema, insertHistoricalSettlementScenario } from "../dist/historicalSettlementScenario.js";

const estimate = { method: "Synthetic calibration", confidence: "medium" };
const reconstruction = { runId: "synthetic-run", methodVersion: "fixture-v1", manifestRef: "synthetic-freeze:candidate",
  estimatedFields: { startedAt: estimate, endedAt: estimate, deliveryIds: estimate } };
const withMileage = { ...reconstruction, estimatedFields: { ...reconstruction.estimatedFields,
  totalDrivenMiles: { ...estimate, lowMiles: 9, highMiles: 11 } } };
const candidate = { startedAt: "2026-03-08T18:00:00Z", endedAt: "2026-03-08T19:00:00Z",
  deliveryIds: [new ObjectId().toHexString()], reconstruction };

test("reconstruction input requires core field provenance and matching bounds for stored mileage", () => {
  assert.equal(reconstructedSessionInputSchema.safeParse(candidate).success, true);
  assert.equal(reconstructedSessionInputSchema.safeParse({ ...candidate, totalDrivenMiles: 10, reconstruction: withMileage }).success, true);
  for (const patch of [
    { totalDrivenMiles: 10 }, { totalDrivenMiles: 12, reconstruction: withMileage }, { reconstruction: withMileage },
    { reconstruction: { ...reconstruction, manifestRef: "" } }, { deliveryIds: [] }, { tripsOfferedByPlatform: { uber_eats: 3 } },
    { reconstruction: { ...reconstruction, estimatedFields: { ...reconstruction.estimatedFields, endedAt: undefined } } },
    { reconstruction: { ...reconstruction, estimatedFields: { ...reconstruction.estimatedFields, startedAt: { ...estimate, confidence: "verified" } } } },
    { reconstruction: { ...reconstruction, manuallyEditedFields: { startedAt: true } } }
  ]) assert.equal(reconstructedSessionInputSchema.safeParse({ ...candidate, ...patch }).success, false);
});

const measure = (value) => ({ ...estimate, kind: "estimated", value });
function scenario(paymentId) {
  return { paymentId, scenarioId: "synthetic-alternative", runId: "synthetic-run", coverageStartDate: "2026-03-01",
    coverageEndDateExclusive: "2026-03-10", coverageScope: "partial_period", coverageAssumptions: "Synthetic activity through the first week only.",
    methodVersion: "fixture-v1", confidence: "low", limitations: "A portion of the hypothetical period has missing inputs.",
    fields: { estimatedEngagedSeconds: measure(3600), estimatedEngagedMiles: { ...measure(8), bounds: { low: 7, high: 9 } },
      estimatedEligibleEarningsExcludingTips: measure(25), modeledGuaranteeBenchmark: measure(44) } };
}

test("scenario schema keeps partial estimates, zero and unknown values distinct and validates date, scope and numeric fields", () => {
  const input = scenario(new ObjectId().toHexString());
  const parsed = historicalSettlementScenarioSchema.parse(input);
  assert.equal(parsed.paymentId.toHexString(), input.paymentId);
  assert.equal(parsed.coverageScope, "partial_period");
  assert.equal(Object.hasOwn(parsed.fields, "reconciliationImpliedGuarantee"), false);
  const full = { ...input, coverageScope: "full_period", fields: { reconciliationImpliedGuarantee: measure(0) } };
  assert.equal(historicalSettlementScenarioSchema.parse(full).fields.reconciliationImpliedGuarantee.value, 0);
  for (const patch of [
    { paymentId: "not-an-id" }, { coverageStartDate: "2026-02-30" }, { coverageEndDateExclusive: input.coverageStartDate },
    { coverageScope: "confirmed" }, { coverageAssumptions: " " }, { limitations: "" }, { fields: {} },
    { fields: { estimatedEngagedSeconds: measure(2.5) } }, { fields: { estimatedEngagedMiles: measure(Infinity) } },
    { fields: { estimatedEligibleEarningsExcludingTips: measure(-1) } }, { fields: { modeledGuaranteeBenchmark: measure(1e20) } },
    { fields: { estimatedEngagedMiles: { ...measure(8), bounds: { low: 9, high: 10 } } } },
    { fields: { estimatedEngagedMiles: { ...measure(8), bounds: { low: 9, high: 7 } } } },
    { fields: { ...input.fields, reportedGuaranteedAmount: measure(37) } }, { settlementDetails: {} }
  ]) assert.equal(historicalSettlementScenarioSchema.safeParse({ ...input, ...patch }).success, false);
});

test.integration("Session provenance and modeled settlements are isolated across History, coverage, economics, and cash APIs", async () => {
  const client = new TestMongoClient(testMongoUri);
  const db = client.db(`historical_provenance_test_${new ObjectId()}`);
  let server;
  try {
    await client.connect();
    await ensureIndexes(db);
    const fail = () => assert.fail("External providers must not run");
    server = createApp(db, fail, fail, () => new Date("2026-03-09T19:00:00Z")).listen(0, "127.0.0.1");
    await once(server, "listening");
    async function api(path, method = "GET", body) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method,
        ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
      return { status: response.status, body: response.headers.get("content-type")?.includes("application/json") ? await response.json() : null,
        cache: response.headers.get("cache-control") };
    }
    const sessions = db.collection("deliverySessions"), links = db.collection("deliveries"), payments = db.collection("earningsAdjustments");
    const merchantId = new ObjectId();
    await db.collection("merchants").insertOne({ _id: merchantId, name: "Synthetic Kitchen", category: "restaurant", city: "Test",
      location: { type: "Point", coordinates: [0, 0] } });
    await db.collection("vehicleEconomics").insertOne({ _id: "primary", vehicleName: "2022 Tesla Model Y Long Range",
      energyCashCostPerMile: 0.25, tireReplacementSetCost: 100, expectedTireSetLifeMiles: 1000, marginalDepreciationCostPerMile: 0.15 });
    const session = (day, hours, fields) => ({ _id: new ObjectId(), startedAt: new Date(`2026-03-0${day}T18:00:00Z`),
      endedAt: new Date(`2026-03-0${day}T${18 + hours}:00:00Z`), ...fields });
    const recorded = session(5, 1, { totalDrivenMiles: 5 });
    const measured = session(6, 2, { totalDrivenMiles: 10, reconstruction: withMileage });
    const missingMiles = session(7, 1, { reconstruction });
    const rows = [recorded, measured, missingMiles];
    await sessions.insertMany(rows);
    const delivery = (row, payout) => ({ _id: new ObjectId(), merchantId, platform: "uber_eats", pickedUpAt: row.startedAt,
      sessionId: row._id, payout, distanceMiles: 2, deliveryDurationSeconds: 900 });
    const observed = [delivery(recorded, 10), delivery(measured, 40), delivery(missingMiles, 30)];
    await links.insertMany(observed);
    const payment = { _id: new ObjectId(), platform: "uber_eats", type: "prop22_guarantee", paymentDate: "2026-03-08", amount: 7,
      coverageStartDate: "2026-03-01", coverageEndDate: "2026-03-08", sessionCoverageConfirmed: true,
      settlementDetails: { eligibleEarningsExcludingTips: 30, reportedGuaranteedAmount: 37 } };
    await payments.insertOne(payment);

    const defaultPath = "/api/efficiency?period=month&asOf=2026-03-08";
    const defaultResult = await api(defaultPath);
    assert.equal(defaultResult.status, 200);
    assert.deepEqual(await api(`${defaultPath}&sessionEvidence=recorded`), defaultResult);
    assert.equal((await api(`${defaultPath}&sessionEvidence=invalid`)).status, 400);
    assert.equal((await api(`${defaultPath}&sessionEvidence=recorded&sessionEvidence=include_reconstructed`)).status, 400);
    assert.equal((await api("/api/dashboard?sessionEvidence=recorded")).status, 400);
    const baseline = defaultResult.body;
    assert.deepEqual(baseline.sessionEvidence, { mode: "recorded", recordedSessionCount: 1, reconstructedSessionCount: 0 });
    assert.equal(baseline.deliveryEfficiency.deliveryCount, 3);
    assert.equal(baseline.deliveryEfficiency.knownPayoutTotal.value, 80);
    assert.equal(baseline.sessionEfficiency.durationHours.value, 1);
    assert.equal(baseline.sessionEfficiency.payoutPerSessionHour.value, 10);
    assert.equal(baseline.sessionEfficiency.totalMiles.value, 5);
    assert.equal(baseline.dataQuality.deliveriesWithoutSessionAssociation, 0);
    assert.equal(baseline.dataQuality.deliveriesWithoutEligibleSessionCoverage, 2);
    assert.equal(baseline.dataQuality.deliveriesLinkedToReconstructedSessions, 2);

    const mixed = (await api(`${defaultPath}&sessionEvidence=include_reconstructed`)).body;
    assert.deepEqual(mixed.sessionEvidence, { mode: "include_reconstructed", recordedSessionCount: 1, reconstructedSessionCount: 2 });
    assert.deepEqual(mixed.deliveryEfficiency, baseline.deliveryEfficiency);
    assert.equal(mixed.dataQuality.deliveriesWithoutEligibleSessionCoverage, 0);
    assert.equal(mixed.dataQuality.sessionsMissingTotalMiles, 1);
    assert.equal(mixed.sessionEfficiency.durationHours.value, 4);
    assert.equal(mixed.sessionEfficiency.knownPayoutTotal.value, 80);
    assert.equal(mixed.sessionEfficiency.payoutPerSessionHour.value, 20);
    assert.equal(mixed.sessionEfficiency.payoutPerSessionHour.reconstructedSampleCount, 2);
    assert.equal(mixed.sessionEfficiency.totalMiles.value, 15);
    assert.equal(mixed.sessionEfficiency.payoutPerSessionMile.value, 50 / 15);
    assert.equal(mixed.sessionEfficiency.payoutPerSessionMile.reconstructedSampleCount, 1);
    assert.equal(mixed.sessionEfficiency.vehicleCost.fullEconomicCost.value, 7.5);
    assert.equal(mixed.sessionEfficiency.estimatedEconomicProfit.value, 42.5);
    assert.equal(mixed.sessionEfficiency.estimatedEconomicProfitPerHour.value, 42.5 / 3);

    const paymentPath = `/api/earnings-adjustments/${payment._id}`;
    const scenarioPath = `${paymentPath}/historical-settlement-scenarios`;
    const cashPath = "/api/dashboard?period=month&asOf=2026-03-08";
    const settlementPath = "/api/efficiency/settlements";
    const [officialBefore, cashBefore, settlementBefore] = await Promise.all([api(paymentPath), api(cashPath), api(settlementPath)]);
    assert.equal(officialBefore.body.reconciliation.status, "matched");
    assert.equal(cashBefore.body.summary.totalEarnings.value, 87);
    assert.equal(cashBefore.body.summary.totalEarnings.prop22Earnings, 7);
    const settlement = settlementBefore.body.data[0];
    assert.equal(settlement.deliveryRevenue.knownTotal, 80);
    assert.equal(settlement.sessionCoverage.completenessConfirmed, true);
    assert.equal(settlement.sessionCoverage.structurallyComplete, false);
    assert.equal(settlement.sessionCoverage.includedSessionCount, 1);
    assert.ok(settlement.sessionCoverage.issues.includes("reconstructed_session_link"));
    assert.equal(settlement.adjustedEarningsPerHour, null);
    assert.deepEqual((await api(scenarioPath)).body, { data: [] });
    assert.equal((await api("/api/earnings-adjustments/invalid/historical-settlement-scenarios")).status, 400);
    await assert.rejects(insertHistoricalSettlementScenario(db, scenario(new ObjectId().toHexString())), /existing Prop 22 payment/);
    const insertions = await Promise.allSettled([1, 2].map(() => insertHistoricalSettlementScenario(db, scenario(String(payment._id)))));
    assert.equal(insertions.filter(({ status }) => status === "fulfilled").length, 1);
    assert.equal(insertions.find(({ status }) => status === "rejected").reason.code, 11000);
    const displayed = await api(scenarioPath);
    assert.equal(displayed.cache, "no-store");
    assert.equal(displayed.body.data.length, 1);
    assert.equal(displayed.body.data[0].coverageScope, "partial_period");
    assert.equal(displayed.body.data[0].fields.modeledGuaranteeBenchmark.value, 44);
    assert.equal(Object.hasOwn(displayed.body.data[0], "paymentId"), false);
    assert.equal((await api(paymentPath, "PATCH", { fields: scenario(String(payment._id)).fields })).status, 400);
    assert.equal((await api(paymentPath, "DELETE")).status, 409);
    assert.equal((await api(scenarioPath, "POST", scenario(String(payment._id)))).status, 404);
    assert.deepEqual(await Promise.all([api(paymentPath), api(cashPath), api(settlementPath)]), [officialBefore, cashBefore, settlementBefore]);
    assert.deepEqual(await payments.findOne({ _id: payment._id }), payment);

    const sessionPath = `/api/delivery-sessions/${measured._id}`;
    const list = (await api("/api/delivery-sessions")).body.data;
    assert.equal(Object.hasOwn(list.find(({ id }) => id === String(recorded._id)), "reconstruction"), false);
    const manual = await api("/api/delivery-sessions", "POST", { startedAt: candidate.startedAt, endedAt: candidate.endedAt });
    assert.equal(manual.status, 201);
    assert.equal(Object.hasOwn(manual.body.data, "reconstruction"), false);
    assert.equal((await api("/api/delivery-sessions", "POST", candidate)).status, 400);
    for (const injection of [{ reconstruction: null }, { reconstruction }, { "reconstruction.runId": "spoof" }, { source: "recorded" }]) {
      assert.equal((await api(sessionPath, "PATCH", { ...injection, notes: "Synthetic mutation" })).status, 400);
    }
    const detail = (await api(sessionPath)).body.data;
    assert.deepEqual(detail.reconstruction, { estimatedFields: withMileage.estimatedFields });
    assert.equal(Object.hasOwn(detail.reconstruction, "manifestRef"), false);
    assert.equal((await api(sessionPath, "PATCH", { deliveryIds: [String(observed[0]._id)] })).status, 409);
    assert.equal((await api(sessionPath, "PATCH", { deliveryIds: [new ObjectId().toHexString()] })).status, 422);
    await sessions.updateOne({ _id: measured._id }, { $set: { associationIntegrity: "pending" } });
    assert.equal((await api(sessionPath, "PATCH", { notes: "Synthetic review" })).status, 409);
    const edit = await api(sessionPath, "PATCH", { startedAt: "2026-03-06T18:01:00Z", totalDrivenMiles: null, deliveryIds: [] });
    assert.equal(edit.status, 200);
    assert.equal(Object.hasOwn(edit.body.data, "totalDrivenMiles"), false);
    assert.equal(Object.hasOwn(edit.body.data, "associationIntegrity"), false);
    assert.deepEqual(edit.body.data.reconstruction.manuallyEditedFields, { startedAt: true, totalDrivenMiles: true });
    assert.deepEqual((await sessions.findOne({ _id: measured._id })).reconstruction,
      { ...withMileage, manuallyEditedFields: { startedAt: true, totalDrivenMiles: true } });
    const { sessionId: _originalLink, ...facts } = observed[1];
    assert.deepEqual(await links.findOne({ _id: facts._id }), facts);
    assert.deepEqual(await api(cashPath), cashBefore);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    try { await db.dropDatabase(); } finally { await client.close(); }
  }
});
