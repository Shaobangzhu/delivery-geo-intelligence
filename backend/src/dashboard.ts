import type { Db, Filter } from "mongodb";
import { z } from "zod";
import { categorySchema, type EarningsAdjustmentDocument, type DeliveryDocument, type MerchantDocument } from "./model.js";

/** Validate against the trusted Los Angeles clock at parse time, not process startup. */
export function createDashboardFilterSchema(now?: Date) {
  return z.strictObject({
    period: z.enum(["week", "month", "year", "all"]).default("week"),
    category: z.union([z.literal("all"), categorySchema]).default("all"),
    asOf: z.iso.date().optional(),
    year: z.union([z.number().int(), z.string().length(4).regex(/^\d{4}$/).transform(Number)]).optional()
  }).superRefine((filters, context) => {
    const today = localDate(now ?? new Date());
    const currentYear = Number(today.slice(0, 4));
    const issue = (field: string, message: string) => context.addIssue({ code: "custom", path: [field], message });
    if (filters.year !== undefined && filters.period !== "year") issue("year", "Year is only supported in Year mode");
    if (filters.year !== undefined && filters.asOf !== undefined) issue("year", "Use year or asOf, not both");
    if (filters.period === "year" || filters.year !== undefined) {
      const year = filters.year ?? Number((filters.asOf ?? today).slice(0, 4));
      if (year < 2026 || year > currentYear) issue("year", "Year must be between 2026 and the current Los Angeles year");
    }
    if (filters.period === "all" && filters.asOf !== undefined && (filters.asOf < "2026-01-01" || filters.asOf > today)) {
      issue("asOf", "All reference date must be between 2026-01-01 and the current Los Angeles date");
    }
  });
}
export const dashboardFilterSchema = createDashboardFilterSchema();
export type DashboardFilters = z.infer<typeof dashboardFilterSchema>;

export const TIME_ZONE = "America/Los_Angeles";
const categories = categorySchema.options;
const localDateFormatter = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const offsetFormatter = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, timeZoneName: "shortOffset" });

export function localDate(instant: Date): string {
  const parts = localDateFormatter.formatToParts(instant);
  const part = (name: string) => parts.find((item) => item.type === name)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function civilDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function offsetMinutes(instant: Date): number {
  const offset = offsetFormatter.formatToParts(instant).find((part) => part.type === "timeZoneName")?.value;
  const match = /^GMT([+-])(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?$/.exec(offset ?? "");
  if (!match) throw new Error("Could not resolve dashboard time zone");
  return (match[1] === "+" ? 1 : -1) * (Number(match[2]) * 60 + Number(match[3] ?? 0) + Number(match[4] ?? 0) / 60);
}

function localMidnight(date: Date): Date {
  const utcMidnight = civilInstant(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()).getTime();
  const offset = offsetMinutes(new Date(utcMidnight + 8 * 60 * 60_000));
  return new Date(utcMidnight - offset * 60_000);
}

export function addCivilDays(date: Date, days: number): Date {
  return civilInstant(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days);
}
function civilInstant(year: number, month: number, day: number): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  return date;
}

/** Inclusive statement dates become a half-open Los Angeles calendar interval. */
export function resolveCoverageDates(startDate: string, endDate: string) {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  return { start: localMidnight(start), endExclusive: localMidnight(addCivilDays(end, 1)), timeZone: TIME_ZONE };
}

export function resolveDashboardFilters(filters: DashboardFilters, now = new Date()) {
  filters = createDashboardFilterSchema(now).parse(filters);
  const anchor = new Date(`${filters.asOf ?? localDate(now)}T00:00:00Z`);
  let startCivil: Date;
  let endCivil: Date;
  if (filters.period === "week") {
    startCivil = addCivilDays(anchor, -((anchor.getUTCDay() + 6) % 7));
    endCivil = addCivilDays(startCivil, 7);
  } else if (filters.period === "month") {
    startCivil = civilInstant(anchor.getUTCFullYear(), anchor.getUTCMonth(), 1);
    endCivil = civilInstant(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 1);
  } else if (filters.period === "year") {
    const year = filters.year ?? anchor.getUTCFullYear();
    startCivil = civilInstant(year, 0, 1);
    endCivil = civilInstant(year + 1, 0, 1);
  } else {
    startCivil = civilInstant(2026, 0, 1);
    endCivil = addCivilDays(anchor, 1);
  }
  return {
    period: filters.period, category: filters.category,
    ...(filters.period === "year" ? { year: startCivil.getUTCFullYear() } : {}), timeZone: TIME_ZONE,
    start: localMidnight(startCivil), endExclusive: localMidnight(endCivil),
    startDate: civilDate(startCivil), endDate: civilDate(addCivilDays(endCivil, -1)),
    startCivil, endCivil
  };
}

type MerchantSummary = { id: string; name: string; category: MerchantDocument["category"]; city: string };
type Ranking = MerchantSummary & { deliveries: number; totalEarnings: number | null; averageEarnings: number | null; sampleCount: number };

function sumKnownPayouts(rows: DeliveryDocument[]) {
  const known = rows.filter((row) => row.payout !== undefined);
  return { value: known.length && known.every((row) => safeMoney(row.payout!) !== null)
    ? safeMoney(known.reduce((sum, row) => sum + row.payout!, 0)) : null, sampleCount: known.length };
}
const safeMoney = (value: number) => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER / 100 ? value : null;

function merchantSummary(merchant: MerchantDocument): MerchantSummary {
  return { id: merchant._id.toHexString(), name: merchant.name, category: merchant.category, city: merchant.city };
}

function rankingByValue(rows: Ranking[], value: "totalEarnings" | "averageEarnings") {
  return [...rows].filter((row) => row.sampleCount > 0 && row[value] !== null).sort((a, b) =>
    (b[value] ?? 0) - (a[value] ?? 0) || b.sampleCount - a.sampleCount || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
  )[0] ?? null;
}

async function resolveDashboardQuery(db: Db, filters: DashboardFilters, now: Date) {
  const range = resolveDashboardFilters(filters, now);
  const merchantFilter: Filter<MerchantDocument> = filters.category === "all" ? {} : { category: filters.category };
  const merchants = await db.collection<MerchantDocument>("merchants").find(merchantFilter).toArray();
  const deliveryFilter: Filter<DeliveryDocument> = {
    pickedUpAt: { $gte: range.start, $lt: range.endExclusive },
    merchantId: { $in: merchants.map((merchant) => merchant._id) }
  };
  return { range, merchants, deliveryFilter };
}

export async function getDestinationHeatmap(db: Db, filters: DashboardFilters, now = new Date()) {
  const { deliveryFilter } = await resolveDashboardQuery(db, filters, now);
  const rows = await db.collection<DeliveryDocument>("deliveries").find(
    { ...deliveryFilter, destinationLocation: { $exists: true } },
    { projection: { _id: 0, destinationLocation: 1 } }
  ).toArray();
  const cells = new Map<string, { location: NonNullable<DeliveryDocument["destinationLocation"]>; count: number }>();
  for (const row of rows) {
    if (!row.destinationLocation) continue;
    const key = row.destinationLocation.coordinates.join(",");
    const cell = cells.get(key) ?? { location: row.destinationLocation, count: 0 };
    cell.count += 1;
    cells.set(key, cell);
  }
  return { cells: [...cells.values()].sort((a, b) => b.count - a.count ||
    a.location.coordinates[0] - b.location.coordinates[0] || a.location.coordinates[1] - b.location.coordinates[1]) };
}

export async function getDashboardAnalytics(db: Db, filters: DashboardFilters, now = new Date()) {
  const { range, merchants, deliveryFilter } = await resolveDashboardQuery(db, filters, now);
  const merchantById = new Map(merchants.map((merchant) => [merchant._id.toHexString(), merchant]));
  const deliveries = await db.collection<DeliveryDocument>("deliveries").find(deliveryFilter).toArray();
  const byMerchant = new Map<string, DeliveryDocument[]>();
  const destinationAreas = new Set<string>();
  for (const delivery of deliveries) {
    const id = delivery.merchantId.toHexString();
    const group = byMerchant.get(id) ?? [];
    group.push(delivery);
    byMerchant.set(id, group);
    if (delivery.destinationLocation) {
      destinationAreas.add(delivery.destinationLocation.coordinates.join(","));
    }
  }

  const rankings: Ranking[] = [...byMerchant].flatMap(([id, rows]) => {
    const merchant = merchantById.get(id);
    if (!merchant) return [];
    const earnings = sumKnownPayouts(rows);
    return [{ ...merchantSummary(merchant), deliveries: rows.length,
      totalEarnings: earnings.value, averageEarnings: earnings.value === null ? null : earnings.value / earnings.sampleCount,
      sampleCount: earnings.sampleCount }];
  }).sort((a, b) => b.deliveries - a.deliveries || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  const categoryDistribution = categories.map((category) => ({
    category, deliveries: deliveries.filter((delivery) => merchantById.get(delivery.merchantId.toHexString())?.category === category).length
  }));

  // Count observations once; then materialize empty calendar buckets.
  const counts = new Map<string, number>();
  const keyLength = filters.period === "all" ? 4 : filters.period === "year" ? 7 : 10;
  for (const delivery of deliveries) {
    const key = localDate(delivery.pickedUpAt).slice(0, keyLength);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const timeline: { date: string; deliveries: number }[] = [];
  for (let date = range.startCivil; date < range.endCivil;) {
    const key = civilDate(date).slice(0, keyLength);
    timeline.push({ date: key, deliveries: counts.get(key) ?? 0 });
    date = filters.period === "all" ? civilInstant(date.getUTCFullYear() + 1, 0, 1)
      : filters.period === "year" ? civilInstant(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
      : addCivilDays(date, 1);
  }

  const pickupVolume = rankings.map((ranking) => ({
    ...ranking, location: merchantById.get(ranking.id)!.location
  }));
  const merchantDiversity = pickupVolume.map(({ id, name, category, city, location }) =>
    ({ id, name, category, city, distinctMerchantCount: 1, location }));
  const earnings = sumKnownPayouts(deliveries);

  // Cash basis: local date strings match the resolved inclusive calendar range.
  // Period adjustments have no defensible merchant/category attribution.
  const payments = filters.category === "all" ? await db.collection<EarningsAdjustmentDocument>("earningsAdjustments").find({
    type: "prop22_guarantee", paymentDate: { $gte: range.startDate, $lte: range.endDate }
  }, { projection: { amount: 1 } }).toArray() : [];
  const prop22Earnings = safeMoney(Math.round(payments.reduce((sum, row) => sum + row.amount, 0) * 100) / 100);
  const unsafeIncome = prop22Earnings === null || (earnings.sampleCount > 0 && earnings.value === null);
  const totalEarnings = {
    value: unsafeIncome || (earnings.value === null && payments.length === 0)
      ? null : safeMoney(Math.round(((earnings.value ?? 0) + prop22Earnings!) * 100) / 100),
    deliveryEarnings: earnings.value, prop22Earnings,
    sampleCount: earnings.sampleCount, deliveryPayoutSampleCount: earnings.sampleCount, prop22PaymentCount: payments.length
  };

  return {
    filters: {
      period: range.period, category: range.category, ...(range.year !== undefined ? { year: range.year } : {}),
      range: { start: range.start.toISOString(), endExclusive: range.endExclusive.toISOString(),
        startDate: range.startDate, endDate: range.endDate, timeZone: range.timeZone }
    },
    summary: {
      totalDeliveries: deliveries.length, uniqueMerchants: rankings.length,
      observedDestinationAreas: destinationAreas.size, totalEarnings,
      topMerchantByOrders: rankings[0] ?? null,
      topMerchantByTotalEarnings: rankingByValue(rankings, "totalEarnings"),
      topMerchantByAverageEarnings: rankingByValue(rankings, "averageEarnings")
    },
    categoryDistribution, pickupTimeline: timeline, topMerchants: rankings,
    map: { pickupVolume, merchantDiversity }
  };
}
