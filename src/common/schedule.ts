/**
 * Helpers for a group's weekly schedule (Group.schedule JSON:
 * [{ day: "Monday", startTime: "16:00", endTime: "17:30" }, …]).
 * Dates are date-only values at UTC midnight (as stored in @db.Date).
 */

export type Slot = { day: string; startTime: string; endTime: string };

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "YYYY-MM-DD" (or any ISO string) → UTC midnight. */
export function toDateOnly(input: string): Date {
  const [y, m, d] = input.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/** UTC-midnight date → "YYYY-MM-DD". */
export function ymd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function weekdayOf(date: Date): string {
  return DAYS[date.getUTCDay()];
}

/** The group's slots on that date's weekday, earliest first. */
export function slotsOn(schedule: unknown, date: Date): Slot[] {
  if (!Array.isArray(schedule)) return [];
  const day = weekdayOf(date);
  return (schedule as Slot[])
    .filter((s) => s && s.day === day && s.startTime && s.endTime)
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
}

/** Do [aStart, aEnd) and [bStart, bEnd) overlap? ("HH:MM" strings compare fine.) */
export function overlaps(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** First and last day of a month (UTC midnight), plus the exclusive end. */
export function monthBounds(year: number, month: number) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const next = new Date(Date.UTC(year, month, 1));
  const last = new Date(next.getTime() - 86_400_000);
  return { first, last, next };
}

export const isHm = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
