import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { serialize } from "../common/serialize";
import type {
  UniformDto,
  ImportUniformsDto,
  BulkDeleteDto,
  UniformAddPaymentDto,
} from "../common/schemas";

import { todayDate } from "../common/dates";
import { LedgerService } from "../billing/ledger.service";

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Normalises price / paid / isPaid into one consistent state.
 * - A free uniform (price 0) has nothing to pay: "paid" is just the flag.
 * - Otherwise paidAmount is clamped to [0, price] and isPaid means fully paid.
 */
function settle(price: number, paidAmount: number, isPaidFlag: boolean) {
  if (price <= 0) return { paidAmount: 0, isPaid: isPaidFlag };
  const paid = clamp(paidAmount, 0, price);
  return { paidAmount: paid, isPaid: paid >= price };
}

@Injectable()
export class UniformsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  /** Records the change in money received on a uniform (see LedgerService). */
  private recordMoney(
    u: { id: string; studentId: string },
    delta: number,
    method?: "CASH" | "BANK_TRANSFER" | "OTHER",
    note?: string,
  ) {
    return this.ledger.record({
      kind: "UNIFORM",
      studentId: u.studentId,
      uniformId: u.id,
      delta,
      method,
      note,
    });
  }

  async list(filter: { isPaid?: boolean }) {
    const uniforms = await this.prisma.uniform.findMany({
      // Students who left are included (flagged `archived`): leaving doesn't
      // settle an unpaid uniform, same rule as monthly payments.
      where: {
        ...(filter.isPaid !== undefined ? { isPaid: filter.isPaid } : {}),
      },
      orderBy: [{ isPaid: "asc" }, { orderedAt: "desc" }],
      include: {
        student: {
          select: { id: true, fullName: true, phoneNumber: true, archived: true },
        },
        supplierOrder: { select: { id: true, number: true, status: true } },
      },
    });
    return serialize(uniforms);
  }

  async create(dto: UniformDto) {
    // If the caller provided paidAmount, trust it (and clamp); otherwise infer
    // from the isPaid flag: paid → fully paid, unpaid → 0.
    const { paidAmount, isPaid } = settle(
      dto.price,
      dto.paidAmount ?? (dto.isPaid ? dto.price : 0),
      dto.isPaid,
    );

    const u = await this.prisma.uniform.create({
      data: {
        studentId: dto.studentId,
        size: dto.size,
        price: dto.price,
        paidAmount,
        isPaid,
        paidAt: isPaid ? todayDate() : null,
        isReceived: dto.isReceived,
        receivedAt: dto.isReceived ? todayDate() : null,
        notes: dto.notes ?? null,
      },
    });
    await this.recordMoney(u, paidAmount);
    return serialize(u);
  }

  async update(id: string, dto: UniformDto) {
    const cur = await this.prisma.uniform.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException("Uniform order not found");

    // paidAmount: what the caller sent, else what's already recorded. Money is
    // only added or removed when the "paid" flag is explicitly flipped — a
    // price edit alone never creates or erases a payment. (Raising the price
    // of a paid order makes it partially paid; lowering it below what was paid
    // just caps it.)
    let paidAmount =
      dto.paidAmount !== undefined ? dto.paidAmount : Number(cur.paidAmount);
    if (dto.paidAmount === undefined) {
      if (dto.isPaid && !cur.isPaid) paidAmount = dto.price;
      if (!dto.isPaid && cur.isPaid) paidAmount = 0;
    }
    const settled = settle(dto.price, paidAmount, dto.isPaid);
    paidAmount = settled.paidAmount;
    const isPaid = settled.isPaid;

    const u = await this.prisma.uniform.update({
      where: { id },
      data: {
        studentId: dto.studentId,
        size: dto.size,
        price: dto.price,
        paidAmount,
        isPaid,
        paidAt: isPaid ? (cur.isPaid ? cur.paidAt : todayDate()) : null,
        isReceived: dto.isReceived,
        receivedAt: dto.isReceived
          ? cur.isReceived
            ? cur.receivedAt
            : todayDate()
          : null,
        notes: dto.notes ?? null,
      },
    });
    await this.recordMoney(u, paidAmount - Number(cur.paidAmount), undefined,
      paidAmount < Number(cur.paidAmount) ? "Correction" : undefined);
    return serialize(u);
  }

  async togglePaid(id: string) {
    const cur = await this.prisma.uniform.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException("Uniform order not found");
    const next = !cur.isPaid;
    const u = await this.prisma.uniform.update({
      where: { id },
      data: {
        isPaid: next,
        // Toggling "paid" jumps paidAmount to full price; toggling "unpaid"
        // resets it to 0 so the running total reflects the new state.
        paidAmount: next ? cur.price : 0,
        paidAt: next ? todayDate() : null,
      },
    });
    await this.recordMoney(u, Number(u.paidAmount) - Number(cur.paidAmount), undefined,
      next ? undefined : "Undo");
    return serialize(u);
  }

  /**
   * Record a partial (or full) payment against an outstanding uniform order.
   * Bumps paidAmount by the given amount, clamped to never exceed price.
   * Auto-flips isPaid when the running total reaches price.
   */
  async addPayment(id: string, dto: UniformAddPaymentDto) {
    const cur = await this.prisma.uniform.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException("Uniform order not found");

    const price = Number(cur.price);
    const before = Number(cur.paidAmount);
    const { paidAmount: next, isPaid } = settle(price, before + dto.amount, true);

    const u = await this.prisma.uniform.update({
      where: { id },
      data: {
        paidAmount: next,
        isPaid,
        paidAt: isPaid && !cur.isPaid ? todayDate() : cur.paidAt,
      },
    });
    await this.recordMoney(u, next - before, dto.paymentMethod);
    return serialize(u);
  }

  /** What a receipt needs: the latest money received and what's left. */
  async receipt(id: string) {
    const u = await this.prisma.uniform.findUnique({
      where: { id },
      include: {
        student: { select: { id: true, fullName: true, phoneNumber: true } },
        transactions: { where: { amount: { gt: 0 } }, orderBy: { createdAt: "desc" }, take: 1 },
      },
    });
    if (!u) throw new NotFoundException("Uniform order not found");
    const last = u.transactions[0] ?? null;
    return serialize({
      kind: "UNIFORM" as const,
      student: u.student,
      size: u.size,
      total: u.price,
      paid: u.paidAmount,
      remaining: Math.max(0, Number(u.price) - Number(u.paidAmount)),
      last: last
        ? { amount: last.amount, date: last.date, method: last.method }
        : Number(u.paidAmount) > 0
          ? { amount: u.paidAmount, date: u.paidAt ?? u.updatedAt, method: "CASH" as const }
          : null,
    });
  }

  async toggleReceived(id: string) {
    const cur = await this.prisma.uniform.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException("Uniform order not found");
    const u = await this.prisma.uniform.update({
      where: { id },
      data: {
        isReceived: !cur.isReceived,
        receivedAt: !cur.isReceived ? todayDate() : null,
      },
    });
    return serialize(u);
  }

  /**
   * Bulk-import uniform orders. Each row is created independently so a single
   * bad row doesn't roll back the whole batch — the frontend surfaces per-row
   * errors.
   */
  async importMany(dto: ImportUniformsDto) {
    const created: { row: number; id: string }[] = [];
    const errors: { row: number; studentId: string; error: string }[] = [];

    // Validate studentIds upfront so we don't make N round-trips.
    const studentIds = Array.from(new Set(dto.uniforms.map((u) => u.studentId)));
    const validStudentIds = new Set(
      (
        await this.prisma.student.findMany({
          where: { id: { in: studentIds } },
          select: { id: true },
        })
      ).map((s) => s.id),
    );

    for (let i = 0; i < dto.uniforms.length; i++) {
      const u = dto.uniforms[i];
      try {
        if (!validStudentIds.has(u.studentId)) {
          throw new Error(`Student not found`);
        }
        // Same rules as a single create: "paid" means the money is recorded.
        const { paidAmount, isPaid } = settle(
          u.price,
          u.paidAmount ?? (u.isPaid ? u.price : 0),
          u.isPaid,
        );
        const created_ = await this.prisma.uniform.create({
          data: {
            studentId: u.studentId,
            size: u.size,
            price: u.price,
            paidAmount,
            isPaid,
            paidAt: isPaid ? todayDate() : null,
            isReceived: u.isReceived,
            receivedAt: u.isReceived ? todayDate() : null,
            notes: u.notes ?? null,
          },
        });
        await this.recordMoney(created_, paidAmount);
        created.push({ row: i + 2, id: created_.id });
      } catch (e) {
        errors.push({
          row: i + 2,
          studentId: u.studentId,
          error: e instanceof Error ? e.message : "Failed to create",
        });
      }
    }

    return { created: created.length, failed: errors.length, errors };
  }

  async remove(id: string) {
    const cur = await this.prisma.uniform.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!cur) throw new NotFoundException("Uniform order not found");
    await this.prisma.uniform.delete({ where: { id } });
    return { success: true };
  }

  async bulkDelete(dto: BulkDeleteDto) {
    const result = await this.prisma.uniform.deleteMany({
      where: { id: { in: dto.ids } },
    });
    return { deleted: result.count };
  }
}
