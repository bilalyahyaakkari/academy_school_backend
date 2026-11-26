/**
 * The academy runs on local (Beirut) time, but the server runs on UTC. Anything
 * that asks "what month / what day is it?" must answer in the academy's
 * timezone, or the first hours of every month (00:00–03:00 local) would still
 * be treated as the previous month.
 *
 * Override with ACADEMY_TZ (any IANA zone, e.g. "Asia/Damascus").
 */
export const ACADEMY_TZ = process.env.ACADEMY_TZ || "Asia/Beirut";

function parts(date: Date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: ACADEMY_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const out: Record<string, string> = {};
  for (const p of fmt.formatToParts(date)) out[p.type] = p.value;
  return { year: Number(out.year), month: Number(out.month), day: Number(out.day) };
}

/** Current year + month (1-12) in the academy's timezone. */
export function currentMonth() {
  const { year, month } = parts();
  return { year, month };
}

/**
 * Today's date in the academy's timezone, as UTC midnight — the shape Prisma
 * expects for `@db.Date` columns, so the stored day never shifts by one.
 */
export function todayDate(): Date {
  const { year, month, day } = parts();
  return new Date(Date.UTC(year, month - 1, day));
}

/** A year+month pair collapsed to a single sortable integer. */
export function ordinal(year: number, month: number) {
  return year * 12 + (month - 1);
}

/**
 * Prisma `where` fragment matching rows whose (year, month) is the current
 * month or later. Used when a fee change should only reprice invoices that
 * aren't history yet.
 */
export function currentOrFutureMonthWhere() {
  const { year, month } = currentMonth();
  return {
    OR: [{ year: { gt: year } }, { year, month: { gte: month } }],
  };
}
