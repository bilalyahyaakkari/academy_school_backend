import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { todayDate } from "../common/dates";
import { PrismaService } from "../prisma/prisma.service";
import { RosterService } from "../roster/roster.service";
import { serialize } from "../common/serialize";
import type { PaymentUpdateDto, AddPaymentDto } from "../common/schemas";
import { LedgerService } from "../billing/ledger.service";
import { FeeService } from "../billing/fee.service";

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly roster: RosterService,
    private readonly ledger: LedgerService,
    private readonly fees: FeeService,
  ) {}

  /**
   * One row per student who belongs to THIS month, with their invoice embedded.
   *
   * The list is exactly the monthly roster — nothing else. That's what keeps
   * each month's payments separate: a student who left in October is still
   * listed under September, a student who came back in December doesn't
   * retroactively appear in the months they were gone, and removing someone
   * from a month removes them from that month's totals too.
   *
   * A removed student's invoice row is NOT deleted — it just stops being part
   * of this month's page. It remains visible on the Outstanding view, which is
   * the cross-month "who still owes us" screen.
   */
  async listForMonth(year: number, month: number) {
    const rosterIds = await this.roster.studentIdsForMonth(year, month);
    if (rosterIds.length === 0) return [];

    const students = await this.prisma.student.findMany({
      where: { id: { in: rosterIds } },
      orderBy: { fullName: "asc" },
      include: {
        group: { select: { id: true, name: true } },
        payments: { where: { year, month }, take: 1 },
      },
    });

    return serialize(students);
  }

  async history(filter: { from?: string; to?: string; status?: string }) {
    // No archived filter: history is history — a student who has left still
    // shows the months they paid for.
    const where: Record<string, unknown> = {};
    if (filter.status === "PAID" || filter.status === "UNPAID" || filter.status === "PARTIAL") {
      where.status = filter.status;
    }
    if (filter.from || filter.to) {
      where.paymentDate = {
        ...(filter.from ? { gte: new Date(filter.from) } : {}),
        ...(filter.to ? { lte: new Date(filter.to) } : {}),
      };
    }

    const take = 500;
    const [payments, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        // Undated (unpaid) invoices go last, not first — Postgres sorts NULLs
        // first on DESC by default.
        orderBy: [
          { paymentDate: { sort: "desc", nulls: "last" } },
          { year: "desc" },
          { month: "desc" },
        ],
        include: { student: { select: { id: true, fullName: true } } },
        take,
      }),
      this.prisma.payment.count({ where }),
    ]);
    return serialize({ rows: payments, total, truncated: total > payments.length });
  }

  /**
   * Aggregates for the dashboard / settings banners, computed in the database
   * instead of from a capped list.
   *   revenue        — money received on invoices of `year`
   *   paymentsCount  — invoices of `year` with any money received
   *   recent         — the latest payments received (any year)
   */
  async stats(year: number) {
    const [agg, paymentsCount, recent] = await Promise.all([
      this.prisma.payment.aggregate({ where: { year }, _sum: { paidAmount: true } }),
      this.prisma.payment.count({ where: { year, paidAmount: { gt: 0 } } }),
      this.prisma.payment.findMany({
        where: { status: { in: ["PAID", "PARTIAL"] }, paymentDate: { not: null } },
        orderBy: [{ paymentDate: "desc" }, { updatedAt: "desc" }],
        include: { student: { select: { id: true, fullName: true } } },
        take: 10,
      }),
    ]);
    return serialize({
      year,
      revenue: Number(agg._sum.paidAmount ?? 0),
      paymentsCount,
      recent,
    });
  }

  /**
   * Creates UNPAID rows for every student on this month's roster who doesn't
   * already have one. Idempotent.
   */
  async generateInvoices(year: number, month: number) {
    // Invoice exactly the students on this month's roster.
    const rosterIds = await this.roster.studentIdsForMonth(year, month);
    if (rosterIds.length === 0) return { created: 0, skipped: 0 };

    const existing = await this.prisma.payment.findMany({
      where: { year, month, studentId: { in: rosterIds } },
      select: { studentId: true },
    });
    const have = new Set(existing.map((e) => e.studentId));
    const missing = rosterIds.filter((id) => !have.has(id));

    // Price = base fee (override > group > default) minus any sibling
    // discount — see FeeService. A zero amount means nothing is owed, so that
    // invoice starts out PAID instead of sitting as "unpaid" forever.
    const prices = await this.fees.priceMonth(year, month, missing);
    const toCreate = missing.map((studentId) => {
      const { amount, discount } = prices.get(studentId) ?? { amount: 0, discount: 0 };
      return {
        studentId,
        year,
        month,
        amount,
        discount,
        status: amount <= 0 ? ("PAID" as const) : ("UNPAID" as const),
      };
    });

    let created = 0;
    if (toCreate.length > 0) {
      // skipDuplicates: the boot catch-up and a manual click can race.
      const res = await this.prisma.payment.createMany({
        data: toCreate,
        skipDuplicates: true,
      });
      created = res.count;
    }
    return { created, skipped: have.size };
  }

  async markPaid(id: string, method: "CASH" | "BANK_TRANSFER" | "OTHER" = "CASH") {
    const p = await this.prisma.payment.findUnique({ where: { id } });
    if (!p) throw new NotFoundException("Payment not found");
    const updated = await this.prisma.payment.update({
      where: { id },
      data: {
        status: "PAID",
        paidAmount: p.amount,
        paymentDate: todayDate(),
        paymentMethod: method,
      },
    });
    await this.ledger.record({
      kind: "FEE",
      studentId: p.studentId,
      paymentId: p.id,
      delta: Number(p.amount) - Number(p.paidAmount),
      method,
    });
    return serialize(updated);
  }

  /**
   * Adds an incremental payment to a Payment row. Status is derived automatically:
   *   newPaid >= total  → PAID
   *   newPaid > 0       → PARTIAL
   *   newPaid == 0      → UNPAID  (rare; shouldn't happen via this endpoint)
   *
   * Caps the new paidAmount at the total (so accidentally entering more than
   * what's owed doesn't create a negative remaining balance).
   */
  async addPayment(id: string, dto: AddPaymentDto) {
    const p = await this.prisma.payment.findUnique({ where: { id } });
    if (!p) throw new NotFoundException("Payment not found");

    const total = Number(p.amount);
    const currentPaid = Number(p.paidAmount);
    const newPaid = Math.min(total, currentPaid + dto.amount);

    const status =
      newPaid >= total ? "PAID" : newPaid > 0 ? "PARTIAL" : "UNPAID";

    const updated = await this.prisma.payment.update({
      where: { id },
      data: {
        paidAmount: newPaid,
        status,
        paymentDate: todayDate(),
        paymentMethod: dto.paymentMethod ?? p.paymentMethod ?? "CASH",
        notes: dto.notes === undefined ? p.notes : dto.notes.trim() || null,
      },
    });
    await this.ledger.record({
      kind: "FEE",
      studentId: p.studentId,
      paymentId: p.id,
      delta: newPaid - currentPaid,
      method: dto.paymentMethod ?? p.paymentMethod ?? "CASH",
    });
    return serialize(updated);
  }

  /**
   * What a receipt needs: the latest money received on this invoice, what's
   * been paid in total and what's left.
   */
  async receipt(id: string) {
    const p = await this.prisma.payment.findUnique({
      where: { id },
      include: {
        student: { select: { id: true, fullName: true, phoneNumber: true } },
        transactions: {
          where: { amount: { gt: 0 } },
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
    });
    if (!p) throw new NotFoundException("Payment not found");
    const last = p.transactions[0] ?? null;
    return serialize({
      kind: "FEE" as const,
      student: p.student,
      month: p.month,
      year: p.year,
      total: p.amount,
      paid: p.paidAmount,
      remaining: Math.max(0, Number(p.amount) - Number(p.paidAmount)),
      last: last
        ? { amount: last.amount, date: last.date, method: last.method }
        : p.paymentDate && Number(p.paidAmount) > 0
          ? { amount: p.paidAmount, date: p.paymentDate, method: p.paymentMethod ?? "CASH" }
          : null,
    });
  }

  async markUnpaid(id: string) {
    const p = await this.prisma.payment.findUnique({ where: { id } });
    if (!p) throw new NotFoundException("Payment not found");
    const updated = await this.prisma.payment.update({
      where: { id },
      data: { status: "UNPAID", paidAmount: 0, paymentDate: null, paymentMethod: null },
    });
    // The ledger keeps the history: the undo is recorded as a reversal.
    await this.ledger.record({
      kind: "FEE",
      studentId: p.studentId,
      paymentId: p.id,
      delta: -Number(p.paidAmount),
      method: p.paymentMethod ?? "CASH",
      note: "Undo",
    });
    return serialize(updated);
  }

  /**
   * Per-student aggregate of unpaid balances across all months.
   * Used by the "Outstanding" view so admins can see at a glance who owes
   * how much, sorted by largest balance first.
   *
   * Students who have left are included (flagged `archived`) — leaving doesn't
   * settle a debt, and hiding them is how balances used to go missing.
   */
  async outstanding() {
    const unpaid = await this.prisma.payment.findMany({
      where: { status: { in: ["UNPAID", "PARTIAL"] } },
      orderBy: [{ year: "asc" }, { month: "asc" }],
      include: {
        student: {
          select: {
            id: true,
            fullName: true,
            phoneNumber: true,
            isActive: true,
            archived: true,
            familyId: true,
            group: { select: { id: true, name: true } },
          },
        },
      },
    });

    const byStudent = new Map<string, {
      studentId: string;
      fullName: string;
      phoneNumber: string | null;
      isActive: boolean;
      archived: boolean;
      /** Students with the same familyId are siblings (one reminder per family). */
      familyId: string | null;
      group: { id: string; name: string } | null;
      unpaidAmount: number;
      unpaidCount: number;
      oldestUnpaid: { month: number; year: number };
      /** Every month still owed, oldest first, with what's left on each. */
      months: { month: number; year: number; due: number }[];
    }>();

    for (const p of unpaid) {
      const due = Number(p.amount) - Number(p.paidAmount);
      if (due <= 0) continue;

      const existing = byStudent.get(p.studentId);
      if (existing) {
        existing.unpaidAmount += due;
        existing.unpaidCount += 1;
        existing.months.push({ month: p.month, year: p.year, due });
      } else {
        byStudent.set(p.studentId, {
          studentId: p.studentId,
          fullName: p.student.fullName,
          phoneNumber: p.student.phoneNumber,
          isActive: p.student.isActive,
          archived: p.student.archived,
          familyId: p.student.familyId,
          group: p.student.group,
          unpaidAmount: due,
          unpaidCount: 1,
          oldestUnpaid: { month: p.month, year: p.year },
          months: [{ month: p.month, year: p.year, due }],
        });
      }
    }

    return Array.from(byStudent.values()).sort(
      (a, b) => b.unpaidAmount - a.unpaidAmount,
    );
  }

  async update(id: string, dto: PaymentUpdateDto) {
    const p = await this.prisma.payment.findUnique({ where: { id } });
    if (!p) throw new NotFoundException("Payment not found");

    const total = Number(p.amount);
    let status = dto.status;
    let paidAmount: number;
    if (status === "PAID") paidAmount = total;
    else if (status === "UNPAID") paidAmount = 0;
    else {
      if (dto.paidAmount === undefined) {
        throw new BadRequestException("paidAmount is required for a partial payment");
      }
      if (dto.paidAmount > total) {
        throw new BadRequestException("Paid amount can't be more than the invoice total");
      }
      paidAmount = dto.paidAmount;
      // Keep the status honest with the amount.
      if (paidAmount <= 0) status = "UNPAID";
      else if (paidAmount >= total) status = "PAID";
    }

    // Only move the payment date when the money actually changed — editing a
    // note on a March payment must not turn it into a payment made today.
    const moneyChanged = paidAmount !== Number(p.paidAmount);
    const paymentDate =
      status === "UNPAID" ? null : moneyChanged || !p.paymentDate ? todayDate() : p.paymentDate;

    const updated = await this.prisma.payment.update({
      where: { id },
      data: {
        status,
        paidAmount,
        paymentMethod: status === "UNPAID" ? null : (dto.paymentMethod ?? p.paymentMethod ?? null),
        paymentDate,
        notes: dto.notes ?? null,
      },
    });
    await this.ledger.record({
      kind: "FEE",
      studentId: p.studentId,
      paymentId: p.id,
      delta: paidAmount - Number(p.paidAmount),
      method: status === "UNPAID" ? (p.paymentMethod ?? "CASH") : (dto.paymentMethod ?? p.paymentMethod ?? "CASH"),
      note: paidAmount < Number(p.paidAmount) ? "Correction" : null,
    });
    return serialize(updated);
  }
}
