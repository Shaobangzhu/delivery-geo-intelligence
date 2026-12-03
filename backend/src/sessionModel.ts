import { ObjectId } from "mongodb";
import { z } from "zod";
import { deliveryPlatformSchema, objectIdSchema } from "./model.js";

export const strategySchema = z.enum(["wide_area_marathon", "home_based_multi_order", "eastvale_local_only", "other"]);
const milesSchema = z.number().finite().nonnegative();
const instantSchema = z.iso.datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value)), "Invalid instant");
export const offerCountSchema = z.number().finite().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const tripsOfferedByPlatformSchema = z.partialRecord(deliveryPlatformSchema, offerCountSchema);
const fields = {
  startedAt: instantSchema,
  endedAt: instantSchema,
  strategy: strategySchema.optional(),
  totalDrivenMiles: milesSchema.optional(),
  taxEligibleBusinessMiles: milesSchema.optional(),
  tripsOfferedByPlatform: tripsOfferedByPlatformSchema.optional(),
  // Retain legacy Session notes in full-document PATCH validation.
  notes: z.string().trim().max(2000).optional()
};
const intervalIsOrdered = ({ startedAt, endedAt }: { startedAt: string; endedAt: string }) => Date.parse(endedAt) > Date.parse(startedAt);
const intervalIssue = { path: ["endedAt"], message: "Must be later than session start" };
export const sessionInputSchema = z.strictObject(fields)
  .refine(intervalIsOrdered, intervalIssue)
  .refine((value) => value.totalDrivenMiles === undefined || value.taxEligibleBusinessMiles === undefined || value.taxEligibleBusinessMiles <= value.totalDrivenMiles,
    { path: ["taxEligibleBusinessMiles"], message: "Cannot exceed total driven miles" });
const deliveryIdsSchema = z.array(objectIdSchema).max(500).refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, "Delivery IDs must be distinct");
export const sessionCreateSchema = sessionInputSchema.safeExtend({ deliveryIds: deliveryIdsSchema.optional() });
export const sessionPatchSchema = z.strictObject({
  startedAt: instantSchema.optional(), endedAt: instantSchema.optional(),
  strategy: strategySchema.nullable().optional(),
  totalDrivenMiles: milesSchema.nullable().optional(),
  taxEligibleBusinessMiles: milesSchema.nullable().optional(),
  tripsOfferedByPlatform: z.partialRecord(deliveryPlatformSchema, offerCountSchema.nullable()).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  deliveryIds: deliveryIdsSchema.optional()
}).refine((value) => Object.keys(value).length > 0, "At least one field is required");

export const provenanceConfidenceSchema = z.enum(["low", "medium", "high", "unknown"]);
export const provenanceReferenceSchema = z.string().min(1).max(160).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:#-]*$/);
const fieldEstimateSchema = z.strictObject({
  method: z.string().trim().min(1).max(240),
  confidence: provenanceConfidenceSchema.optional()
});
const mileageEstimateSchema = fieldEstimateSchema.extend({ lowMiles: milesSchema, highMiles: milesSchema })
  .refine(({ lowMiles, highMiles }) => lowMiles <= highMiles, { path: ["highMiles"], message: "Mileage bounds must be ordered" });
export const reconstructionSchema = z.strictObject({
  runId: provenanceReferenceSchema,
  methodVersion: provenanceReferenceSchema,
  manifestRef: provenanceReferenceSchema,
  estimatedFields: z.strictObject({
    startedAt: fieldEstimateSchema,
    endedAt: fieldEstimateSchema,
    deliveryIds: fieldEstimateSchema,
    totalDrivenMiles: mileageEstimateSchema.optional()
  }),
  manuallyEditedFields: z.strictObject({
    startedAt: z.literal(true).optional(), endedAt: z.literal(true).optional(), totalDrivenMiles: z.literal(true).optional()
  }).optional()
});
export const reconstructedSessionInputSchema = z.strictObject({
  startedAt: instantSchema, endedAt: instantSchema, totalDrivenMiles: milesSchema.optional(),
  deliveryIds: deliveryIdsSchema.min(1),
  reconstruction: reconstructionSchema.omit({ manuallyEditedFields: true })
}).refine(intervalIsOrdered, intervalIssue).refine(({ reconstruction, totalDrivenMiles }) => {
  const estimate = reconstruction.estimatedFields.totalDrivenMiles;
  return totalDrivenMiles === undefined ? estimate === undefined
    : estimate !== undefined && totalDrivenMiles >= estimate.lowMiles && totalDrivenMiles <= estimate.highMiles;
}, { path: ["reconstruction", "estimatedFields", "totalDrivenMiles"], message: "Stored estimated mileage requires matching bounds" });

export const recordedSessionFilter = { reconstruction: { $exists: false } } as const;
export const sessionEvidenceSchema = z.enum(["recorded", "include_reconstructed"]);
export type SessionEvidence = z.infer<typeof sessionEvidenceSchema>;

export interface DeliverySessionDocument {
  _id: ObjectId;
  startedAt: Date;
  endedAt: Date;
  strategy?: z.infer<typeof strategySchema>;
  totalDrivenMiles?: number;
  taxEligibleBusinessMiles?: number;
  tripsOfferedByPlatform?: z.infer<typeof tripsOfferedByPlatformSchema>;
  notes?: string;
  reconstruction?: z.infer<typeof reconstructionSchema>;
  // Durable fail-closed marker for an unfinished multi-document association write.
  associationIntegrity?: "pending";
}
export function sessionFieldsResponse({ _id, startedAt, endedAt, reconstruction, ...fields }: DeliverySessionDocument) {
  return { id: _id.toHexString(), startedAt: startedAt.toISOString(), endedAt: endedAt.toISOString(),
    sessionDurationSeconds: (endedAt.getTime() - startedAt.getTime()) / 1000, ...fields,
    ...(reconstruction && { reconstruction: { estimatedFields: reconstruction.estimatedFields, manuallyEditedFields: reconstruction.manuallyEditedFields } }) };
}

const costSchema = z.number().finite().nonnegative();
const profileFields = {
  vehicleName: z.literal("2022 Tesla Model Y Long Range"),
  energyCashCostPerMile: costSchema,
  tireReplacementSetCost: costSchema,
  expectedTireSetLifeMiles: z.number().finite().positive().optional(),
  marginalDepreciationCostPerMile: costSchema.optional()
};
export const vehicleProfileSchema = z.strictObject(profileFields).refine(
  (value) => value.expectedTireSetLifeMiles === undefined || Number.isFinite(value.tireReplacementSetCost / value.expectedTireSetLifeMiles),
  { path: ["expectedTireSetLifeMiles"], message: "Tire life must produce a finite rate" }
);
export const vehicleProfilePatchSchema = z.strictObject({
  energyCashCostPerMile: costSchema.optional(), tireReplacementSetCost: costSchema.optional(),
  expectedTireSetLifeMiles: profileFields.expectedTireSetLifeMiles.unwrap().nullable().optional(),
  marginalDepreciationCostPerMile: costSchema.nullable().optional()
}).refine((value) => Object.keys(value).length > 0, "At least one field is required");
export type VehicleEconomicsProfile = z.infer<typeof vehicleProfileSchema>;
export type VehicleProfileDocument = VehicleEconomicsProfile & { _id: "primary" };

export const taxYearSchema = z.coerce.number().int().min(2000).max(2100);
export const annualMileageSchema = z.strictObject({
  totalVehicleMiles: milesSchema, uberEatsBusinessMiles: milesSchema,
  realtorBusinessMiles: milesSchema.optional(), otherBusinessMiles: milesSchema.optional(),
  taxMethod: z.literal("standard_mileage")
}).refine((value) => value.uberEatsBusinessMiles + (value.realtorBusinessMiles ?? 0) + (value.otherBusinessMiles ?? 0) <= value.totalVehicleMiles,
  { path: ["totalVehicleMiles"], message: "Known business miles cannot exceed annual vehicle miles" });
export type VehicleTaxYearRecord = z.infer<typeof annualMileageSchema> & { taxYear: number };
export type VehicleTaxYearDocument = VehicleTaxYearRecord & { _id: number };
