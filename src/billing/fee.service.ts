import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { currentOrFutureMonthWhere } from "../common/dates";
import { monthBounds, slotsOn, ymd } from "../common/schedule";

export type InvoicePrice = { amount: number; discount: number };

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The single place that decides what a student owes for a month.
 *
 *   base fee   = per-student override > group fee > Settings.defaultFee
 *   sibling    = when the student has linked siblings on the same month's
 *                roster, the one with the highest base fee pays in full and
 *                every other one gets Settings' sibling discount
 *
 * `repriceUnpaid` re-applies this to invoices that are still untouched
 * (UNPAID, nothing paid) from the current month onwards, whenever something
 * that affects the price changes. Past months and anything with money on it
 * keep the price they had.
 */
@Injectable()
export class FeeService {
  constructor(private readonly prisma: PrismaService) {}

  private async settings() {
    const s = await this.prisma.settings.findUnique({
      where: { id: "singleton" },
      select: { defaultFee: true, siblingDiscountType: true, siblingDiscountValue: true },
    });
    return {
      defaultFee: Number(s?.defaultFee ?? 0),
      type: s?.siblingDiscountType ?? "NONE",
      value: Number(s?.siblingDiscountValue ?? 0),
    };
  }

  /** Prices for these students' invoices of one month. */
  async priceMonth(year: number, month: number, studentIds: string[]) {
    const out = new Map<string, InvoicePrice>();
    if (studentIds.length === 0) return out;
    const cfg = await this.settings();

    const select = {
      id: true,
      familyId: true,
      monthlyFee: true,
      group: { select: { monthlyFee: true } },
    } satisfies Prisma.StudentSelect;
    const students = await this.prisma.student.findMany({
      where: { id: { in: studentIds } },
      select,
    });

    const base = (s: (typeof students)[number]) =>
      s.monthlyFee != null
        ? Number(s.monthlyFee)
        : s.group
          ? Number(s.group.monthlyFee)
          : cfg.defaultFee;

    // Siblings that count are the ones on this month's roster.
    const familyIds = Array.from(
      new Set(students.map((s) => s.familyId).filter((f): f is string => !!f)),
    );
    const families = new Map<string, { id: string; base: number }[]>();
    if (cfg.type !== "NONE" && cfg.value > 0 && familyIds.length > 0) {
      const enrolled = await this.prisma.enrollment.findMany({
        where: { year, month, student: { familyId: { in: familyIds } } },
        select: { student: { select } },
      });
      for (const { student } of enrolled) {
        const list = families.get(student.familyId!) ?? [];
        list.push({ id: student.id, base: base(student) });
        families.set(student.familyId!, list);
      }
      for (const list of families.values()) {
        list.sort((a, b) => b.base - a.base || a.id.localeCompare(b.id));
      }
    }

    for (const s of students) {
      const b = base(s);
      let discount = 0;
      const fam = s.familyId ? families.get(s.familyId) : undefined;
      if (fam && fam.length > 1 && fam[0].id !== s.id && fam.some((m) => m.id === s.id)) {
        discount =
          cfg.type === "PERCENT"
            ? round2((b * Math.min(cfg.value, 100)) / 100)
            : Math.min(cfg.value, b);
      }
      out.set(s.id, { amount: round2(b - discount), discount: round2(discount) });
    }
    return out;
  }

  /** Everyone in the same families as these students (including them). */
  async withFamily(studentIds: string[]) {
    if (studentIds.length === 0) return [];
    const rows = await this.prisma.student.findMany({
      where: { id: { in: studentIds } },
      select: { familyId: true },
    });
    const fams = rows.map((r) => r.familyId).filter((f): f is string => !!f);
    if (fams.length === 0) return studentIds;
    const members = await this.prisma.student.findMany({
      where: { familyId: { in: fams } },
      select: { id: true },
    });
    return Array.from(new Set([...studentIds, ...members.map((m) => m.id)]));
  }

  /**
   * Re-prices untouched invoices (UNPAID, nothing paid) from the current month
   * onwards. `studentIds` limits it (their siblings are included
   * automatically); omit it to reprice everyone.
   */
  async repriceUnpaid(studentIds?: string[]) {
    const ids = studentIds ? await this.withFamily(studentIds) : undefined;
    if (ids && ids.length === 0) return 0;
    const invoices = await this.prisma.payment.findMany({
      where: {
        status: "UNPAID",
        paidAmount: 0,
        // An amount the admin fixed (e.g. a prorated first month) is final.
        locked: false,
        ...currentOrFutureMonthWhere(),
        ...(ids ? { studentId: { in: ids } } : {}),
      },
      select: { id: true, studentId: true, year: true, month: true, amount: true, discount: true },
    });

    const byMonth = new Map<string, typeof invoices>();
    for (const inv of invoices) {
      const k = `${inv.year}-${inv.month}`;
      byMonth.set(k, [...(byMonth.get(k) ?? []), inv]);
    }

    let changed = 0;
    for (const list of byMonth.values()) {
      const { year, month } = list[0];
      const prices = await this.priceMonth(year, month, list.map((i) => i.studentId));
      for (const inv of list) {
        const p = prices.get(inv.studentId);
        if (!p) continue;
        if (Number(inv.amount) === p.amount && Number(inv.discount) === p.discount) continue;
        await this.prisma.payment.update({
          where: { id: inv.id },
          data: {
            amount: p.amount,
            discount: p.discount,
            // A zero-fee invoice is settled from the start.
            ...(p.amount <= 0 ? { status: "PAID" as const } : {}),
          },
        });
        changed++;
      }
    }
    return changed;
  }

  /**
   * The days a group actually trains in a month, each session counted once:
   * weekly-slot days (one session per group per day), minus cancelled ones,
   * with a rescheduled session counted on its real date (so it can move into
   * or out of the month), plus any extra checklist that exists.
   */
  async monthOccurrences(groupId: string, year: number, month: number): Promise<string[]> {
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
      select: { schedule: true },
    });
    if (!group) return [];
    const { first, last, next } = monthBounds(year, month);
    const sessions = await this.prisma.attendanceSession.findMany({
      where: {
        groupId,
        OR: [{ date: { gte: first, lt: next } }, { movedToDate: { gte: first, lt: next } }],
      },
      select: { date: true, movedToDate: true, cancelled: true },
    });
    const byDate = new Map(sessions.map((s) => [ymd(s.date), s]));
    const inMonth = (d: Date) => d >= first && d < next;
    const out: string[] = [];
    const counted = new Set<string>();

    for (let d = new Date(first); d <= last; d = new Date(d.getTime() + 86_400_000)) {
      if (slotsOn(group.schedule, d).length === 0) continue;
      const key = ymd(d);
      counted.add(key);
      const s = byDate.get(key);
      if (s?.cancelled) continue;
      const actual = s?.movedToDate ?? d;
      if (inMonth(actual)) out.push(ymd(actual));
    }
    // Sessions not on a weekly-slot day of this month: extra checklists, or
    // sessions moved in from another month.
    for (const s of sessions) {
      if (counted.has(ymd(s.date)) || s.cancelled) continue;
      const actual = s.movedToDate ?? s.date;
      if (inMonth(actual)) out.push(ymd(actual));
    }
    return out.sort();
  }
}
