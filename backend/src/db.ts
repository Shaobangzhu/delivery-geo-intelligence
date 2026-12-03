import type { Db } from "mongodb";
import type { DeliveryDocument, MerchantDocument } from "./model.js";
import { historicalSettlementScenarios } from "./historicalSettlementScenario.js";

export const DATABASE_NAME = "delivery_geo_intelligence";

export async function ensureIndexes(db: Db): Promise<void> {
  const merchants = db.collection<MerchantDocument>("merchants");
  const deliveries = db.collection<DeliveryDocument>("deliveries");

  await Promise.all([
    db.collection("earningsAdjustments").createIndex({ paymentDate: -1 }),
    historicalSettlementScenarios(db).createIndex({ paymentId: 1, runId: 1, scenarioId: 1 }, { unique: true }),
    db.collection("deliverySessions").createIndex({ startedAt: -1, _id: -1 }),
    deliveries.createIndex({ sessionId: 1 }, { sparse: true }),
    merchants.createIndex({ location: "2dsphere" }),
    deliveries.createIndex({ destinationLocation: "2dsphere" }),
    deliveries.createIndex({ pickedUpAt: -1, _id: -1 }),
    deliveries.createIndex({ merchantId: 1, pickedUpAt: -1 })
  ]);
}
