import { z } from "zod";
import { resolveCoverageDates } from "../../dashboard.js";
import type { SessionSelection } from "./observations.js";
import { daysIn, type Interval } from "./scope.js";

export const windows = [
  { window: "lunch", startLocal: "11:00", endLocal: "12:30", startMinutes: 660, endMinutes: 750 },
  { window: "dinner", startLocal: "16:00", endLocal: "17:30", startMinutes: 960, endMinutes: 1050 }
] as const;
export const windowSchema = z.enum(["lunch", "dinner"]);
export const operatingHoursShape = {
  startLocal: z.enum(["11:00", "16:00"]),
  endLocal: z.enum(["12:30", "17:30"])
};
export function operatingSlots(interval: Interval) {
  return daysIn(interval).filter((date) => {
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    return weekday >= 1 && weekday <= 5;
  }).flatMap((date) => {
    // Los Angeles offset transitions occur on Sundays. Each operating slot is a weekday.
    const midnight = resolveCoverageDates(date, date).start.getTime();
    return windows.map((window) => ({
      date, ...window, start: midnight + window.startMinutes * 60_000, end: midnight + window.endMinutes * 60_000
    }));
  });
}

export function classifyOperatingSessions(selection: SessionSelection, interval: Interval) {
  const slots = operatingSlots(interval);
  return selection.records.map((record) => {
    const start = record.session.startedAt.getTime();
    const end = record.session.endedAt.getTime();
    return {
      ...record,
      wholeWindow: slots.find((slot) => start >= slot.start && end <= slot.end)?.window,
      overlapping: new Set(slots.filter((slot) => start < slot.end && end > slot.start).map((slot) => slot.window))
    };
  });
}

export function operatingWindowLabel({ window, startLocal, endLocal }: typeof windows[number]) {
  return { window, startLocal, endLocal };
}
