import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { serialize } from "../common/serialize";
import { todayDate } from "../common/dates";

function toDateOnly(input: string): Date {
  const [y, m, d] = input.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

const METHODS = ["CASH", "BANK_TRANSFER", "OTHER"] as const;

/** Money reports, read from the ledger (Transaction). */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The cash report for a day (or a range): every amount received, with
   * totals per payment method and per kind (monthly fees vs uniforms).
   * Reversals (undo / corrections) appear as negative lines so the totals
   * match what should really be in the cash box.
   */
  async daily(opts: { date?: string; from?: string; to?: string }) {
    const from = opts.from ? toDateOnly(opts.from) : opts.date ? toDateOnly(opts.date) : todayDate();
    const to = opts.to ? toDateOnly(opts.to) : from;

    const rows = await this.prisma.transaction.findMany({
      where: { date: { gte: from, lte: to } },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      include: {
        student: { select: { id: true, fullName: true } },
        payment: { select: { id: true, month: true, year: true } },
        uniform: { select: { id: true, size: true } },
      },
    });

    const cents = (n: unknown) => Math.round(Number(n) * 100);
    const byMethod = Object.fromEntries(METHODS.map((m) => [m, 0])) as Record<
      (typeof METHODS)[number],
      number
    >;
    const byKind = { FEE: 0, UNIFORM: 0 };
    let total = 0;
    for (const r of rows) {
      const c = cents(r.amount);
      total += c;
      byMethod[r.method] += c;
      byKind[r.kind] += c;
    }
    const money = (c: number) => c / 100;

    return serialize({
      from,
      to,
      total: money(total),
      count: rows.length,
      byMethod: Object.fromEntries(Object.entries(byMethod).map(([k, v]) => [k, money(v)])),
      byKind: { FEE: money(byKind.FEE), UNIFORM: money(byKind.UNIFORM) },
      transactions: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        amount: r.amount,
        method: r.method,
        date: r.date,
        note: r.note,
        createdAt: r.createdAt,
        student: r.student,
        payment: r.payment,
        uniform: r.uniform,
      })),
    });
  }
}
