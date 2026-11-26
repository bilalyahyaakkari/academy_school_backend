import { Injectable } from "@nestjs/common";
import type { PaymentMethod } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { todayDate } from "../common/dates";

/**
 * Writes the money ledger: one Transaction per amount that changed hands.
 *
 * Invoices and uniforms only keep a running total (`paidAmount`). Every place
 * that changes that total calls `record()` with the difference, so the ledger
 * always adds up to the totals — and the daily cash report, receipts and
 * history can say exactly what came in, when, and how.
 */
@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  /** Records `delta` (new paid total − old paid total). No-op when 0. */
  async record(entry: {
    kind: "FEE" | "UNIFORM";
    studentId: string;
    paymentId?: string;
    uniformId?: string;
    delta: number;
    method?: PaymentMethod | null;
    note?: string | null;
  }) {
    const amount = Math.round(entry.delta * 100) / 100;
    if (amount === 0) return null;
    return this.prisma.transaction.create({
      data: {
        kind: entry.kind,
        studentId: entry.studentId,
        paymentId: entry.paymentId ?? null,
        uniformId: entry.uniformId ?? null,
        amount,
        method: entry.method ?? "CASH",
        date: todayDate(),
        note: entry.note ?? null,
      },
    });
  }
}
