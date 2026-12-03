import { ProviderObservability } from "./observability/collector.js";
import { registerSystemRoutes } from "./observability/routes.js";
import { getAnnualSummaries } from "./uberAnnualSummary.js";
import express, { type NextFunction, type Request, type Response } from "express";
import { ObjectId, type Db, type Filter, type Sort } from "mongodb";
import { z, ZodError } from "zod";
import { GeocodingError, type DestinationGeocoder, type MerchantGeocoder } from "./geocoding.js";
import { createDashboardFilterSchema, getDashboardAnalytics, getDestinationHeatmap } from "./dashboard.js";
import {
  deliveryInputSchema, deliveryPatchSchema, deliveryQuerySchema, deliveryResponse,
  merchantInputSchema, merchantPatchSchema, merchantResponse, objectIdSchema,
  earningsAdjustmentInputSchema, earningsAdjustmentPatchSchema, earningsAdjustmentResponse,
  earningsAdjustmentPersistedSchema, earningsAdjustmentQuerySchema,
  type EarningsAdjustmentDocument, type DeliveryDocument, type MerchantDocument
} from "./model.js";

import { reconcileSettlement } from "./settlement.js";
import { registerSessionRoutes } from "./sessionRoutes.js";
import { getEfficiencyAnalytics } from "./efficiency.js";
import { sessionEvidenceSchema } from "./sessionModel.js";
import { historicalSettlementScenarios } from "./historicalSettlementScenario.js";
import { getSettlementEfficiency, SettlementEfficiencyLimitError } from "./settlementEfficiency.js";
import { registerAiRoutes } from "./ai/routes.js";
import { createInsights, type Insights } from "./ai/decision/insights.js";

function invalid(response: Response, error: ZodError) {
  return response.status(400).json({
    error: "Invalid request",
    details: error.issues.map((issue) => ({ field: issue.path.join(".") || "request", message: issue.message }))
  });
}

function geocodingFailure(response: Response, error: GeocodingError, subject: "Destination" | "Merchant" = "Destination") {
  const status = error.code === "no_match" || error.code === "low_confidence" ? 422
    : error.code === "network_error" ? 503 : 502;
  return response.status(status).json({ error: `${subject} geocoding failed`, code: error.code });
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const sorts: Record<string, Sort> = {
  newest: { pickedUpAt: -1, _id: -1 },
  oldest: { pickedUpAt: 1, _id: 1 },
  payoutDesc: { payout: -1, _id: -1 },
  payoutAsc: { payout: 1, _id: 1 },
  distanceDesc: { distanceMiles: -1, _id: -1 },
  distanceAsc: { distanceMiles: 1, _id: 1 }
};
const sessionEvidenceQuery = z.object({ sessionEvidence: sessionEvidenceSchema.default("recorded") });

export function createReferenceCoordinator() {
  let referenceWrite = Promise.resolve();
  return async function withReferenceWrite<T>(operation: () => Promise<T>): Promise<T> {
    const previous = referenceWrite;
    let release!: () => void;
    referenceWrite = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { return await operation(); }
    finally { release(); }
  };
}

export function createApp(db: Db, geocodeDestination: DestinationGeocoder, geocodeMerchant: MerchantGeocoder,
  clock: () => Date = () => new Date(), observer = new ProviderObservability({ mongodb: true, arcgis_geocoding: null, openai: null }),
  insights: Insights = createInsights(null, "unconfigured", observer.observeAi)) {
  const app = express();
  const merchants = db.collection<MerchantDocument>("merchants");
  const deliveries = db.collection<DeliveryDocument>("deliveries");
  const adjustments = db.collection<EarningsAdjustmentDocument>("earningsAdjustments");
  const settlementScenarios = historicalSettlementScenarios(db);
  const withReferenceWrite = createReferenceCoordinator();
  app.use(express.json({ limit: "32kb" }));
  registerSystemRoutes(app, db, observer);
  registerSessionRoutes(app, db, withReferenceWrite, invalid);
  registerAiRoutes(app, db, withReferenceWrite, insights, clock);

  app.get("/api/efficiency/settlements", async (_request, response) => {
    try { return response.json(await withReferenceWrite(() => getSettlementEfficiency(db))); }
    catch (error) {
      if (error instanceof SettlementEfficiencyLimitError) return response.status(503).json({ error: "Settlement efficiency dataset exceeds local analysis limits" });
      throw error;
    }
  });

  app.get("/api/efficiency", async (request, response) => {
    const now = clock();
    const { sessionEvidence, ...filters } = request.query;
    const evidence = sessionEvidenceQuery.safeParse({ sessionEvidence });
    if (!evidence.success) return invalid(response, evidence.error);
    const parsed = createDashboardFilterSchema(now).safeParse(filters);
    if (!parsed.success) return invalid(response, parsed.error);
    return response.json(await withReferenceWrite(() => getEfficiencyAnalytics(db, parsed.data, now, evidence.data.sessionEvidence)));
  });

  app.get("/api/uber-annual-summaries", async (_request, response) => {
    response.setHeader("Cache-Control", "no-store");
    try { return response.json(await withReferenceWrite(() => getAnnualSummaries(db))); }
    catch { return response.status(503).json({ error: "Annual statements are unavailable" }); }
  });

  app.get("/api/health", async (_request, response) => {
    try {
      await db.command({ ping: 1 });
      response.json({ status: "ok" });
    } catch {
      response.status(503).json({ status: "unavailable" });
    }
  });

  app.get("/api/dashboard", async (request, response) => {
    const now = clock();
    const parsed = createDashboardFilterSchema(now).safeParse(request.query);
    if (!parsed.success) return invalid(response, parsed.error);
    return response.json(await withReferenceWrite(() => getDashboardAnalytics(db, parsed.data, now)));
  });

  app.get("/api/dashboard/destination-heatmap", async (request, response) => {
    const now = clock();
    const parsed = createDashboardFilterSchema(now).safeParse(request.query);
    if (!parsed.success) return invalid(response, parsed.error);
    return response.json(await withReferenceWrite(() => getDestinationHeatmap(db, parsed.data, now)));
  });

  app.get("/api/earnings-adjustments", async (request, response) => {
    const query = earningsAdjustmentQuerySchema.safeParse(request.query);
    if (!query.success) return invalid(response, query.error);
    const platform = query.data.platform;
    const filter: Filter<EarningsAdjustmentDocument> = platform === undefined ? {} : {
      platform: platform === "unknown" ? { $exists: false } : platform
    };
    const rows = await adjustments.find(filter).sort({ paymentDate: -1, _id: -1 }).toArray();
    return response.json({ data: rows.map(earningsAdjustmentResponse) });
  });
  app.get("/api/earnings-adjustments/:id", async (request, response) => {
    const id = objectIdSchema.safeParse(request.params.id);
    if (!id.success) return invalid(response, id.error);
    const row = await adjustments.findOne({ _id: new ObjectId(id.data) });
    if (!row) return response.status(404).json({ error: "Payment not found" });
    return response.json({ data: earningsAdjustmentResponse(row), reconciliation: reconcileSettlement(row) });
  });
  app.get("/api/earnings-adjustments/:id/historical-settlement-scenarios", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const id = objectIdSchema.safeParse(request.params.id);
    if (!id.success) return invalid(response, id.error);
    const paymentId = new ObjectId(id.data);
    return withReferenceWrite(async () => {
      if (!(await adjustments.findOne({ _id: paymentId, type: "prop22_guarantee" }, { projection: { _id: 1 } }))) {
        return response.status(404).json({ error: "Payment not found" });
      }
      const rows = await settlementScenarios.find({ paymentId }, { projection: { _id: 0, runId: 1, scenarioId: 1,
        coverageStartDate: 1, coverageEndDateExclusive: 1, coverageScope: 1, coverageAssumptions: 1,
        methodVersion: 1, confidence: 1, limitations: 1, fields: 1 } })
        .sort({ runId: 1, scenarioId: 1 }).toArray();
      return response.json({ data: rows });
    });
  });
  app.post("/api/earnings-adjustments", async (request, response) => {
    const parsed = earningsAdjustmentInputSchema.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    const row = { _id: new ObjectId(), ...parsed.data };
    await withReferenceWrite(() => adjustments.insertOne(row));
    return response.status(201).json({ data: earningsAdjustmentResponse(row), reconciliation: reconcileSettlement(row) });
  });
  app.patch("/api/earnings-adjustments/:id", async (request, response) => {
    const id = objectIdSchema.safeParse(request.params.id);
    if (!id.success) return invalid(response, id.error);
    const patch = earningsAdjustmentPatchSchema.safeParse(request.body);
    if (!patch.success) return invalid(response, patch.error);
    return withReferenceWrite(async () => {
      const existing = await adjustments.findOne({ _id: new ObjectId(id.data) });
      if (!existing) return response.status(404).json({ error: "Payment not found" });
      const { _id, ...fields } = existing;
      const merged: Record<string, unknown> = { ...fields, ...patch.data };
      if (patch.data.settlementDetails && typeof patch.data.settlementDetails === "object") {
        const details: Record<string, unknown> = { ...existing.settlementDetails, ...patch.data.settlementDetails };
        for (const [key, value] of Object.entries(details)) if (value === null) delete details[key];
        merged.settlementDetails = details;
      }
      for (const key of ["coverageStartDate", "coverageEndDate", "notes", "settlementDetails"]) if (merged[key] === null) delete merged[key];
      const platformChanged = patch.data.platform !== undefined && patch.data.platform !== existing.platform;
      // Reassignment always requires a later, separate confirmation, even if this
      // request also sends true. Prior confirmation cannot prove the new scope.
      if (platformChanged) merged.sessionCoverageConfirmed = false;
      const validated = earningsAdjustmentPersistedSchema.safeParse(merged);
      if (!validated.success) return invalid(response, validated.error);
      const set: Record<string, unknown> = {};
      const unset: Record<string, ""> = {};
      for (const [key, value] of Object.entries(patch.data)) {
        if (key === "settlementDetails" && value !== null) {
          for (const [field, entry] of Object.entries(value)) {
            if (entry === null) unset[`settlementDetails.${field}`] = "";
            else set[`settlementDetails.${field}`] = entry;
          }
        } else if (value === null) unset[key] = "";
        else set[key] = value;
      }
      if (platformChanged) set.sessionCoverageConfirmed = false;
      const updated = await adjustments.findOneAndUpdate({ _id }, {
        ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {})
      }, { returnDocument: "after" });
      if (!updated) return response.status(404).json({ error: "Payment not found" });
      return response.json({ data: earningsAdjustmentResponse(updated), reconciliation: reconcileSettlement(updated) });
    });
  });
  app.delete("/api/earnings-adjustments/:id", async (request, response) => {
    const id = objectIdSchema.safeParse(request.params.id);
    if (!id.success) return invalid(response, id.error);
    const paymentId = new ObjectId(id.data);
    return withReferenceWrite(async () => {
      if (await settlementScenarios.findOne({ paymentId }, { projection: { _id: 1 } })) {
        return response.status(409).json({ error: "Payment has historical settlement estimates and cannot be deleted" });
      }
      if (!(await adjustments.deleteOne({ _id: paymentId })).deletedCount) return response.status(404).json({ error: "Payment not found" });
      return response.status(204).send();
    });
  });

  app.get("/api/merchants", async (_request, response) => {
    const rows = await merchants.find().sort({ name: 1, _id: 1 }).toArray();
    const counts = await deliveries.aggregate<{ _id: ObjectId; count: number }>([
      { $match: { merchantId: { $in: rows.map((merchant) => merchant._id) } } },
      { $group: { _id: "$merchantId", count: { $sum: 1 } } }
    ]).toArray();
    const countById = new Map(counts.map((row) => [row._id.toHexString(), row.count]));
    response.json({ data: rows.map((merchant) => merchantResponse(merchant, countById.get(merchant._id.toHexString()) ?? 0)) });
  });

  app.get("/api/merchants/:id", async (request, response) => {
    const parsed = objectIdSchema.safeParse(request.params.id);
    if (!parsed.success) return invalid(response, parsed.error);
    const id = new ObjectId(parsed.data);
    const merchant = await merchants.findOne({ _id: id });
    if (!merchant) return response.status(404).json({ error: "Merchant not found" });
    const deliveryCount = await deliveries.countDocuments({ merchantId: id });
    return response.json({ data: merchantResponse(merchant, deliveryCount) });
  });

  app.post("/api/merchants", async (request, response) => {
    const parsed = merchantInputSchema.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    let location: MerchantDocument["location"];
    try {
      location = await geocodeMerchant(parsed.data.publicAddress);
    } catch (error) {
      if (error instanceof GeocodingError) return geocodingFailure(response, error, "Merchant");
      throw error;
    }
    const merchant: MerchantDocument = { _id: new ObjectId(), ...parsed.data, location };
    await withReferenceWrite(() => merchants.insertOne(merchant));
    return response.status(201).json({ data: merchantResponse(merchant, 0) });
  });

  app.patch("/api/merchants/:id", async (request, response) => {
    const id = objectIdSchema.safeParse(request.params.id);
    if (!id.success) return invalid(response, id.error);
    const parsed = merchantPatchSchema.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    const objectId = new ObjectId(id.data);
    const existing = await merchants.findOne({ _id: objectId });
    if (!existing) return response.status(404).json({ error: "Merchant not found" });
    const changes = parsed.data;
    const set: Partial<MerchantDocument> = { ...changes };
    if (changes.publicAddress !== undefined && changes.publicAddress !== existing.publicAddress) {
      try {
        set.location = await geocodeMerchant(changes.publicAddress);
      } catch (error) {
        if (error instanceof GeocodingError) return geocodingFailure(response, error, "Merchant");
        throw error;
      }
    }
    const updated = await withReferenceWrite(() => merchants.findOneAndUpdate({ _id: objectId }, { $set: set }, { returnDocument: "after" }));
    if (!updated) return response.status(404).json({ error: "Merchant not found" });
    const deliveryCount = await deliveries.countDocuments({ merchantId: objectId });
    return response.json({ data: merchantResponse(updated, deliveryCount) });
  });

  app.delete("/api/merchants/:id", async (request, response) => {
    const parsed = objectIdSchema.safeParse(request.params.id);
    if (!parsed.success) return invalid(response, parsed.error);
    const id = new ObjectId(parsed.data);
    const outcome = await withReferenceWrite(async () => {
      if (!(await merchants.findOne({ _id: id }, { projection: { _id: 1 } }))) return "missing";
      if (await deliveries.countDocuments({ merchantId: id })) return "referenced";
      await merchants.deleteOne({ _id: id });
      return "deleted";
    });
    if (outcome === "missing") return response.status(404).json({ error: "Merchant not found" });
    if (outcome === "referenced") return response.status(409).json({ error: "Merchant has delivery history and cannot be deleted" });
    return response.status(204).end();
  });

  app.get("/api/deliveries", async (request, response) => {
    const parsed = deliveryQuerySchema.safeParse(request.query);
    if (!parsed.success) return invalid(response, parsed.error);
    const { platform, search, category, from, to, sort, page, pageSize } = parsed.data;
    const filter: Filter<DeliveryDocument> = {};
    if (platform !== undefined) filter.platform = platform === "unknown" ? { $exists: false } : platform;
    if (search || category) {
      const merchantFilter: Filter<MerchantDocument> = {};
      if (search) merchantFilter.name = { $regex: escapeRegex(search), $options: "i" };
      if (category) merchantFilter.category = category;
      const matches = await merchants.find(merchantFilter, { projection: { _id: 1 } }).toArray();
      filter.merchantId = { $in: matches.map((merchant) => merchant._id) };
    }
    if (from || to) {
      filter.pickedUpAt = {
        ...(from ? { $gte: new Date(from) } : {}),
        ...(to ? { $lt: new Date(to) } : {})
      };
    }
    const [total, rows] = await Promise.all([
      deliveries.countDocuments(filter),
      deliveries.find(filter).sort(sorts[sort]).skip((page - 1) * pageSize).limit(pageSize).toArray()
    ]);
    return response.json({ data: rows.map(deliveryResponse), pagination: {
      page, pageSize, total, totalPages: Math.ceil(total / pageSize)
    } });
  });

  app.get("/api/deliveries/:id", async (request, response) => {
    const parsed = objectIdSchema.safeParse(request.params.id);
    if (!parsed.success) return invalid(response, parsed.error);
    const delivery = await deliveries.findOne({ _id: new ObjectId(parsed.data) });
    if (!delivery) return response.status(404).json({ error: "Delivery not found" });
    return response.json({ data: deliveryResponse(delivery) });
  });

  app.post("/api/deliveries", async (request, response) => {
    const parsed = deliveryInputSchema.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    const merchantId = new ObjectId(parsed.data.merchantId);
    if (!(await merchants.findOne({ _id: merchantId }, { projection: { _id: 1 } }))) {
      return response.status(422).json({ error: "Merchant not found" });
    }
    let destinationLocation: DeliveryDocument["destinationLocation"];
    if (parsed.data.destinationAddress !== undefined) {
      try {
        destinationLocation = await geocodeDestination(parsed.data.destinationAddress);
      } catch (error) {
        if (error instanceof GeocodingError) return geocodingFailure(response, error);
        throw error;
      }
    }
    const delivery: DeliveryDocument = {
      _id: new ObjectId(), merchantId, platform: parsed.data.platform, pickedUpAt: new Date(parsed.data.pickedUpAt),
      ...(parsed.data.payout === undefined ? {} : { payout: parsed.data.payout }),
      ...(parsed.data.distanceMiles === undefined ? {} : { distanceMiles: parsed.data.distanceMiles }),
      ...(parsed.data.deliveryDurationSeconds === undefined ? {} : { deliveryDurationSeconds: parsed.data.deliveryDurationSeconds }),
      ...(destinationLocation === undefined ? {} : { destinationLocation }),
      ...(parsed.data.notes === undefined ? {} : { notes: parsed.data.notes })
    };
    const inserted = await withReferenceWrite(async () => {
      if (!(await merchants.findOne({ _id: merchantId }, { projection: { _id: 1 } }))) return false;
      await deliveries.insertOne(delivery);
      return true;
    });
    if (!inserted) return response.status(422).json({ error: "Merchant not found" });
    return response.status(201).json({ data: deliveryResponse(delivery) });
  });

  app.patch("/api/deliveries/:id", async (request, response) => {
    const id = objectIdSchema.safeParse(request.params.id);
    if (!id.success) return invalid(response, id.error);
    const parsed = deliveryPatchSchema.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    const changes = parsed.data;
    if (!(await deliveries.findOne({ _id: new ObjectId(id.data) }, { projection: { _id: 1 } }))) {
      return response.status(404).json({ error: "Delivery not found" });
    }
    if (changes.merchantId && !(await merchants.findOne({ _id: new ObjectId(changes.merchantId) }, { projection: { _id: 1 } }))) {
      return response.status(422).json({ error: "Merchant not found" });
    }
    const set: Partial<DeliveryDocument> = {};
    const unset: Record<string, ""> = {};
    if (changes.platform !== undefined) set.platform = changes.platform;
    if (changes.merchantId !== undefined) set.merchantId = new ObjectId(changes.merchantId);
    if (changes.pickedUpAt !== undefined) set.pickedUpAt = new Date(changes.pickedUpAt);
    if (changes.destinationAddress !== undefined) {
      try {
        set.destinationLocation = await geocodeDestination(changes.destinationAddress);
      } catch (error) {
        if (error instanceof GeocodingError) return geocodingFailure(response, error);
        throw error;
      }
    }
    for (const field of ["payout", "distanceMiles", "deliveryDurationSeconds", "notes"] as const) {
      const value = changes[field];
      if (value === null) unset[field] = "";
      else if (value !== undefined) Object.assign(set, { [field]: value });
    }
    const write = async () => {
      if (changes.merchantId && !(await merchants.findOne({ _id: new ObjectId(changes.merchantId) }, { projection: { _id: 1 } }))) {
        return { status: "merchant_missing" as const };
      }
      const updated = await deliveries.findOneAndUpdate(
        { _id: new ObjectId(id.data) },
        { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) },
        { returnDocument: "after" }
      );
      return { status: "updated" as const, delivery: updated };
    };
    const outcome = await withReferenceWrite(write);
    if (outcome.status === "merchant_missing") return response.status(422).json({ error: "Merchant not found" });
    if (!outcome.delivery) return response.status(404).json({ error: "Delivery not found" });
    return response.json({ data: deliveryResponse(outcome.delivery) });
  });

  app.delete("/api/deliveries/:id", async (request, response) => {
    const parsed = objectIdSchema.safeParse(request.params.id);
    if (!parsed.success) return invalid(response, parsed.error);
    const result = await withReferenceWrite(() => deliveries.deleteOne({ _id: new ObjectId(parsed.data) }));
    if (!result.deletedCount) return response.status(404).json({ error: "Delivery not found" });
    return response.status(204).end();
  });

  // Do not echo request contents or driver errors, which could contain private data.
  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    const status = typeof error === "object" && error !== null && "status" in error ? error.status : undefined;
    if (status === 400) return response.status(400).json({ error: "Invalid JSON body" });
    if (status === 413) return response.status(413).json({ error: "Request body too large" });
    return response.status(500).json({ error: "Internal server error" });
  });
  return app;
}
