import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { TestMongoClient, serviceUri } from "../backend/test/support/database.mjs";
import { createApp } from "../backend/dist/app.js";
import { ensureIndexes } from "../backend/dist/db.js";
import { insertHistoricalSettlementScenario } from "../backend/dist/historicalSettlementScenario.js";
import { reconstructedSessionInputSchema } from "../backend/dist/sessionModel.js";
import { ProviderObservability } from "../backend/dist/observability/collector.js";
import { monitorMongo } from "../backend/dist/observability/mongodb.js";
import { createInsights } from "../backend/dist/ai/decision/insights.js";

// This entrypoint never imports production index/config, dotenv, or a live SDK client.
globalThis.fetch = () => { throw new Error("External fetch is forbidden in the E2E backend"); };
const memory = process.env.DGI_TEST_MONGO_MODE === "service" ? null : await MongoMemoryServer.create({
  binary: { version: "7.0.24", downloadDir: fileURLToPath(new URL("../node_modules/.cache/mongodb-binaries/", import.meta.url)) },
  instance: { ip: "127.0.0.1", storageEngine: "wiredTiger" }
});
const client = new TestMongoClient(memory ? memory.getUri() : serviceUri(process.env), { monitorCommands: true });
const db = client.db("e2e_test");
// TestMongoClient hashes names into this namespace; guard every destructive operation too.
function guardedDatabase() {
  assert.match(db.databaseName, /^dgi_ci_test_[a-f0-9]{24}$/);
  return db;
}
const fixtureTime = "2026-03-08T20:00:00.000Z";
let app, observer, geocode, unmonitor = () => {};
const ids = ["111111111111111111111111", "222222222222222222222222"];
// Resolve the backend workspace's pinned driver, whether hoisted or nested.
const { ObjectId } = createRequire(new URL("../backend/package.json", import.meta.url))("mongodb");
async function reset() {
  unmonitor();
  await guardedDatabase().dropDatabase();
  await ensureIndexes(db);
  await db.collection("merchants").insertMany(ids.map((id, index) => ({
    _id: new ObjectId(id), name: index ? "Synthetic Market" : "Synthetic Cafe",
    category: index ? "grocery" : "restaurant", publicAddress: `Synthetic business site ${index + 1}`,
    city: "Synthetic City", location: { type: "Point", coordinates: [0.01 + index * 0.01, 0.01] }
  })));
  await db.collection("deliveries").insertMany([
    { platform: "uber_eats", merchantId: new ObjectId(ids[0]), pickedUpAt: new Date("2026-03-08T17:00:00Z"), destinationLocation: { type: "Point", coordinates: [0.01, 0.01] }, payout: 12.5, distanceMiles: 4, deliveryDurationSeconds: 1200 },
    { platform: "doordash", merchantId: new ObjectId(ids[1]), pickedUpAt: new Date("2026-03-07T17:00:00Z"), payout: 7.5, distanceMiles: 2, deliveryDurationSeconds: 600 },
    { merchantId: new ObjectId(ids[0]), pickedUpAt: new Date("2026-03-01T17:00:00Z"), destinationLocation: { type: "Point", coordinates: [0.01, 0.01] }, payout: 10, distanceMiles: 3, deliveryDurationSeconds: 900 }
  ]);
  await db.collection("earningsAdjustments").insertOne({ type: "prop22_guarantee", paymentDate: "2026-03-08", amount: 5 });
  observer = new ProviderObservability({ mongodb: true, arcgis_geocoding: true, openai: false });
  unmonitor = monitorMongo(client, observer);
  geocode = async (address) => {
    assert.match(address, /^Synthetic (business site|destination zone) /);
    observer.record({ provider: "arcgis_geocoding", operation: "geocode", outcome: "success", evidence: "success", durationMs: 1 });
    return { type: "Point", coordinates: [0.01, 0.01] };
  };
  app = createApp(db, geocode, geocode, () => new Date(fixtureTime), observer);
}

async function enableInsights(mode) {
  const isolated = guardedDatabase();
  await isolated.collection("deliveries").deleteMany({});
  const sessions = ["2026-02-02", "2026-02-03", "2026-03-02", "2026-03-03", "2026-03-04"].map((date, index) => ({
    _id: new ObjectId(), startedAt: new Date(`${date}T19:00:00Z`), endedAt: new Date(`${date}T20:00:00Z`),
    strategy: "eastvale_local_only", totalDrivenMiles: index < 2 ? 10 : 70, tripsOfferedByPlatform: { uber_eats: 4, doordash: 2 }
  }));
  await isolated.collection("deliverySessions").insertMany(sessions);
  await isolated.collection("deliveries").insertMany(sessions.map((session, index) => ({
    platform: index % 2 ? "uber_eats" : "doordash", merchantId: new ObjectId(ids[0]), sessionId: session._id,
    pickedUpAt: session.startedAt, payout: index < 2 ? 20 : 25, distanceMiles: 2
  })));
  if (mode === "scripted") await isolated.collection("vehicleEconomics").insertOne({
    _id: "primary", vehicleName: "Synthetic vehicle", energyCashCostPerMile: 0.1, tireReplacementSetCost: 500,
    expectedTireSetLifeMiles: 10_000, marginalDepreciationCostPerMile: 0.35
  });
  const provider = { async create({ input }) {
    if (mode === "provider-failure") throw new Error("Synthetic provider is unavailable");
    const { baseline, choices } = JSON.parse(input[0].content);
    let claim, recommendation;
    if (baseline.scenario === "platform_time_allocation") {
      claim = choices.find(({ type }) => type === "completed_payout");
      recommendation = { type: "balanced_platform_test", window: "lunch" };
    } else if (baseline.scenario === "profitability_diagnosis") {
      claim = choices.find(({ type }) => type === "coverage_only");
      recommendation = { type: "audit_session_coverage" };
    } else {
      if (input.length === 1) return { status: "completed", output: [{
        type: "function_call", name: "strategy_dayparts", call_id: "synthetic_dayparts",
        arguments: JSON.stringify({ strategy: "eastvale_local_only" })
      }] };
      const { choices: dayparts } = JSON.parse(input.at(-1).output);
      claim = dayparts.find(({ type }) => type === "session_daypart");
      recommendation = { type: "localized_pilot", clusterEvidenceId: baseline.clusters[0].evidenceId,
        strategy: "eastvale_local_only", window: "lunch" };
    }
    assert.ok(claim, "Scripted selection must use a backend-issued claim");
    return { status: "completed", output: [], output_text: JSON.stringify({ ...claim, recommendation }) };
  } };
  const insights = createInsights(provider, "scripted", observer.observeAi);
  app = createApp(db, geocode, geocode, () => new Date(fixtureTime), observer, insights);
}

async function addPickupAreas() {
  const isolated = guardedDatabase();
  for (const [index, payout] of [18, 14.5, 11].entries()) {
    const merchantId = new ObjectId();
    await isolated.collection("merchants").insertOne({ _id: merchantId, name: `Synthetic pickup ${index + 2}`,
      category: "restaurant", city: "Synthetic City", location: { type: "Point", coordinates: [0.05 + 0.04 * index, 0.01] } });
    await isolated.collection("deliveries").insertMany(Array.from({ length: index === 0 ? 4 : 3 }, (_, observation) => ({
      merchantId, pickedUpAt: new Date("2026-03-02T17:00:00Z"), payout: observation === 3 ? null : payout, distanceMiles: 2
    })));
  }
}

async function addHistoricalProvenance() {
  const isolated = guardedDatabase();
  const deliveries = isolated.collection("deliveries");
  const estimate = { method: "Synthetic calibration", confidence: "medium" };
  const pickup = await deliveries.findOne({ platform: "uber_eats" });
  const { startedAt, endedAt, totalDrivenMiles, reconstruction } = reconstructedSessionInputSchema.parse({
    startedAt: "2026-03-08T16:30:00Z", endedAt: "2026-03-08T18:30:00Z", totalDrivenMiles: 8, deliveryIds: [String(pickup._id)],
    reconstruction: { runId: "synthetic-run", methodVersion: "fixture-v1", manifestRef: "synthetic-freeze",
      estimatedFields: { startedAt: estimate, endedAt: estimate, deliveryIds: estimate, totalDrivenMiles: { ...estimate, lowMiles: 7, highMiles: 9 } } }
  });
  const { insertedId } = await isolated.collection("deliverySessions").insertOne({ startedAt: new Date(startedAt), endedAt: new Date(endedAt), totalDrivenMiles, reconstruction });
  await deliveries.updateOne({ _id: pickup._id }, { $set: { sessionId: insertedId } });
  const payment = await isolated.collection("earningsAdjustments").findOne({ type: "prop22_guarantee" });
  await insertHistoricalSettlementScenario(isolated, {
    paymentId: String(payment._id), runId: "synthetic-run", scenarioId: "fixture-scenario", methodVersion: "fixture-v1",
    coverageStartDate: "2026-03-01", coverageEndDateExclusive: "2026-03-09", coverageScope: "partial_period",
    coverageAssumptions: "Modeled only from available synthetic work.", confidence: "low", limitations: "Other days are outside the modeled observations.",
    fields: { estimatedEngagedSeconds: { ...estimate, kind: "estimated", value: 1800 },
      estimatedEngagedMiles: { ...estimate, kind: "estimated", value: 4 },
      estimatedEligibleEarningsExcludingTips: { ...estimate, kind: "estimated", value: 12 },
      modeledGuaranteeBenchmark: { ...estimate, kind: "hypothetical", value: 22 } }
  });
}

const server = createServer(async (request, response) => {
  try {
    if (request.method === "POST" && request.url === "/__e2e/reset") {
      await reset();
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ synthetic: true, fixtureTime }));
    } else if (request.method === "POST" && request.url === "/__e2e/provider-failure") {
      observer.record({ provider: "arcgis_geocoding", operation: "geocode", outcome: "failure", evidence: "failure", durationMs: 25, errorCategory: "rate_limit" });
      response.writeHead(204).end();
    } else if (request.method === "POST" && ["/__e2e/insights/scripted", "/__e2e/insights/provider-failure"].includes(request.url)) {
      await enableInsights(request.url.split("/").at(-1));
      response.writeHead(204).end();
    } else if (request.method === "POST" && request.url === "/__e2e/insights/pickup-areas") {
      await addPickupAreas();
      response.writeHead(204).end();
    } else if (request.method === "POST" && request.url === "/__e2e/historical-provenance") {
      await addHistoricalProvenance();
      response.writeHead(204).end();
    } else if (request.method === "GET" && request.url === "/__e2e/ready") {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ synthetic: true, fixtureTime }));
    } else app(request, response);
  } catch {
    // Never put database/provider exception objects in artifacts.
    response.writeHead(500).end("Synthetic harness failure");
  }
});
async function close() {
  await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  unmonitor();
  try { await guardedDatabase().dropDatabase(); } finally { await client.close(); await memory?.stop(); }
}
try {
  await client.connect();
  await reset();
  server.listen(4310, "127.0.0.1");
  let closing = false;
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {
    if (closing) return;
    closing = true;
    void close().catch(() => { process.exitCode = 1; });
  });
} catch {
  await client.close();
  await memory?.stop();
  throw new Error("Synthetic E2E backend startup failed");
}
