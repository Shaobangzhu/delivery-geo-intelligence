import { z } from "zod";
import { addCivilDays, localDate, resolveCoverageDates, TIME_ZONE } from "../../dashboard.js";

export const scenarioCatalog = Object.freeze({
  platform_time_allocation: Object.freeze({ optionalTool: "paired_offers" }),
  profitability_diagnosis: Object.freeze({ optionalTool: "strategy_comparison" }),
  localized_delivery_strategy: Object.freeze({ optionalTool: "strategy_comparison" })
} as const);

export type Scenario = keyof typeof scenarioCatalog;
export const scenarioSchema = z.enum(Object.keys(scenarioCatalog) as Scenario[]);

const intervalSchema = z.strictObject({
  startDate: z.iso.date(),
  endDateExclusive: z.iso.date(),
  start: z.iso.datetime(),
  endExclusive: z.iso.datetime()
});
const baseScope = {
  timeZone: z.literal(TIME_ZONE),
  category: z.literal("all"),
  recent: intervalSchema
};
export const operationalScopeSchema = z.strictObject({ ...baseScope, targetWeek: intervalSchema });
export const economicScopeSchema = z.strictObject({ ...baseScope, previous: intervalSchema });
export const geographicScopeSchema = z.strictObject(baseScope);
export type Interval = z.infer<typeof intervalSchema>;

const isoDay = (date: Date) => date.toISOString().slice(0, 10);
function interval(startDay: Date, endDay: Date): Interval {
  const startDate = isoDay(startDay);
  const { start, endExclusive } = resolveCoverageDates(startDate, isoDay(addCivilDays(endDay, -1)));
  return { startDate, endDateExclusive: isoDay(endDay), start: start.toISOString(), endExclusive: endExclusive.toISOString() };
}

export function resolveDecisionScopes(now: Date) {
  const today = new Date(`${localDate(now)}T00:00:00Z`);
  const recentStart = addCivilDays(today, -28);
  const nextMonday = addCivilDays(today, 7 - (today.getUTCDay() + 6) % 7);
  const base = { timeZone: TIME_ZONE, category: "all", recent: interval(recentStart, today) } as const;
  return {
    platform_time_allocation: { ...base, targetWeek: interval(nextMonday, addCivilDays(nextMonday, 5)) },
    profitability_diagnosis: { ...base, previous: interval(addCivilDays(today, -56), recentStart) },
    localized_delivery_strategy: base
  };
}

export function daysIn(interval: Interval): string[] {
  const days: string[] = [];
  let day = new Date(`${interval.startDate}T00:00:00Z`);
  while (isoDay(day) < interval.endDateExclusive) {
    days.push(isoDay(day));
    day = addCivilDays(day, 1);
  }
  return days;
}

export function contains(pickup: Date, interval: Interval) {
  const instant = pickup.getTime();
  return instant >= Date.parse(interval.start) && instant < Date.parse(interval.endExclusive);
}
