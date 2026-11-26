import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { serialize } from "../common/serialize";
import { toDateOnly } from "../common/schedule";
import { todayDate } from "../common/dates";
import type { SupplierOrderCreateDto, SupplierReceiptDto } from "../common/schemas";

/** Letter sizes, smallest to largest (same grouping as the Uniforms page). */
const LETTER_SIZES = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "2XL", "XXXL", "3XL", "4XL"];

/** "xxl" and "XXL" are one size; blank → "—". */
export function sizeKey(raw: string | null | undefined): string {
  const s = (raw ?? "").trim() || "—";
  return LETTER_SIZES.includes(s.toUpperCase()) ? s.toUpperCase() : s;
}

/** Kids' numeric sizes first, then letter sizes in order, then the rest. */
export function compareSizes(a: string, b: string): number {
  const num = (s: string) => {
    const m = /^(\d+(?:\.\d+)?)\s*[a-z]*$/i.exec(s);
    return m ? Number(m[1]) : null;
  };
  const rank = (s: string) => (num(s) !== null ? 0 : LETTER_SIZES.includes(s.toUpperCase()) ? 1 : 2);
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0) return num(a)! - num(b)! || a.localeCompare(b);
  if (ra === 1) return LETTER_SIZES.indexOf(a.toUpperCase()) - LETTER_SIZES.indexOf(b.toUpperCase());
  return a.localeCompare(b);
}

const orderInclude = {
  lines: true,
  receipts: { include: { lines: true }, orderBy: { receivedAt: "asc" as const } },
  uniforms: {
    select: {
      id: true,
      size: true,
      isReceived: true,
      isPaid: true,
      student: { select: { id: true, fullName: true } },
    },
  },
};

type OrderRow = NonNullable<
  Awaited<ReturnType<PrismaService["supplierOrder"]["findUnique"]>>
> & {
  lines: { size: string; quantity: number }[];
  receipts: { id: string; receivedAt: Date; note: string | null; createdAt: Date; lines: { size: string; quantity: number }[] }[];
};

/**
 * Supplier orders for uniforms. An order is built from students' requests;
 * its lines are a snapshot of the quantities ordered per size. Deliveries
 * (SupplierReceipt) can come in batches and may include sizes that weren't
 * ordered. All of this is separate from handing a uniform to the player
 * (Uniform.isReceived) and from the player paying for it.
 */
@Injectable()
export class SupplierOrdersService {
  constructor(private readonly prisma: PrismaService) {}

  /** Per size: ordered, received so far, missing, extra. */
  private reconcile(order: OrderRow) {
    const ordered = new Map(order.lines.map((l) => [l.size, l.quantity]));
    const received = new Map<string, number>();
    for (const r of order.receipts)
      for (const l of r.lines) received.set(l.size, (received.get(l.size) ?? 0) + l.quantity);
    const sizes = Array.from(new Set([...ordered.keys(), ...received.keys()])).sort(compareSizes);
    const rows = sizes.map((size) => {
      const o = ordered.get(size) ?? 0;
      const r = received.get(size) ?? 0;
      return { size, ordered: o, received: r, missing: Math.max(0, o - r), extra: Math.max(0, r - o) };
    });
    const totals = rows.reduce(
      (t, r) => ({
        ordered: t.ordered + r.ordered,
        received: t.received + r.received,
        missing: t.missing + r.missing,
        extra: t.extra + r.extra,
      }),
      { ordered: 0, received: 0, missing: 0, extra: 0 },
    );
    const state =
      order.status === "DRAFT"
        ? ("DRAFT" as const)
        : totals.received === 0
          ? ("ORDERED" as const)
          : totals.missing > 0
            ? ("PARTIAL" as const)
            : ("RECEIVED" as const);
    return { rows, totals, state };
  }

  private shape(order: OrderRow & { uniforms?: unknown[] }) {
    const { rows, totals, state } = this.reconcile(order);
    return serialize({
      id: order.id,
      number: order.number,
      status: order.status,
      /** DRAFT · ORDERED (nothing in yet) · PARTIAL (something missing) · RECEIVED */
      state,
      notes: order.notes,
      orderedAt: order.orderedAt,
      createdAt: order.createdAt,
      lines: [...order.lines].sort((a, b) => compareSizes(a.size, b.size)).map((l) => ({ size: l.size, quantity: l.quantity })),
      reconciliation: rows,
      totals,
      receipts: order.receipts.map((r) => ({
        id: r.id,
        receivedAt: r.receivedAt,
        note: r.note,
        createdAt: r.createdAt,
        lines: [...r.lines].sort((a, b) => compareSizes(a.size, b.size)).map((l) => ({ size: l.size, quantity: l.quantity })),
      })),
      uniforms: order.uniforms ?? [],
    });
  }

  async list() {
    const orders = await this.prisma.supplierOrder.findMany({
      orderBy: { number: "desc" },
      include: orderInclude,
    });
    return orders.map((o) => this.shape(o as OrderRow));
  }

  async findOne(id: string) {
    const o = await this.prisma.supplierOrder.findUnique({ where: { id }, include: orderInclude });
    if (!o) throw new NotFoundException("Supplier order not found");
    return this.shape(o as OrderRow);
  }

  /** Requests already in an order that isn't fully received yet. */
  private async inOpenOrders(uniformIds: string[]) {
    const rows = await this.prisma.uniform.findMany({
      where: { id: { in: uniformIds }, supplierOrderId: { not: null } },
      select: {
        id: true,
        size: true,
        student: { select: { fullName: true } },
        supplierOrder: { include: orderInclude },
      },
    });
    return rows
      .filter((u) => u.supplierOrder && this.reconcile(u.supplierOrder as OrderRow).state !== "RECEIVED")
      .map((u) => ({
        uniformId: u.id,
        size: sizeKey(u.size),
        studentName: u.student.fullName,
        orderId: u.supplierOrder!.id,
        orderNumber: u.supplierOrder!.number,
      }));
  }

  /** Quantities per size for these requests, and which are already ordered. */
  async preview(uniformIds: string[]) {
    const uniforms = await this.prisma.uniform.findMany({
      where: { id: { in: uniformIds } },
      select: { id: true, size: true },
    });
    if (uniforms.length !== uniformIds.length) throw new NotFoundException("Uniform request not found");
    const qty = new Map<string, number>();
    for (const u of uniforms) qty.set(sizeKey(u.size), (qty.get(sizeKey(u.size)) ?? 0) + 1);
    const lines = Array.from(qty.entries())
      .sort(([a], [b]) => compareSizes(a, b))
      .map(([size, quantity]) => ({ size, quantity }));
    return serialize({
      lines,
      total: uniforms.length,
      alreadyOrdered: await this.inOpenOrders(uniformIds),
    });
  }

  /**
   * Creates a DRAFT order from these requests (lines = the quantities per
   * size right now) and links the requests to it. Requests already in an open
   * order are refused unless `allowReorder` is set (then they move to this one).
   */
  async create(dto: SupplierOrderCreateDto) {
    const ids = Array.from(new Set(dto.uniformIds));
    const preview = await this.preview(ids);
    if (preview.alreadyOrdered.length > 0 && !dto.allowReorder) {
      throw new ConflictException({
        message: "Some of these are already in an open supplier order",
        alreadyOrdered: preview.alreadyOrdered,
      });
    }
    const order = await this.prisma.$transaction(async (tx) => {
      const o = await tx.supplierOrder.create({
        data: {
          notes: dto.notes ?? null,
          lines: { create: preview.lines.map((l) => ({ size: l.size, quantity: l.quantity })) },
        },
      });
      await tx.uniform.updateMany({ where: { id: { in: ids } }, data: { supplierOrderId: o.id } });
      return o;
    });
    return this.findOne(order.id);
  }

  /** Confirms the order was sent to the supplier (done by hand, e.g. WhatsApp). */
  async markOrdered(id: string) {
    const o = await this.prisma.supplierOrder.findUnique({ where: { id } });
    if (!o) throw new NotFoundException("Supplier order not found");
    await this.prisma.supplierOrder.update({
      where: { id },
      data: { status: "ORDERED", orderedAt: o.orderedAt ?? new Date() },
    });
    return this.findOne(id);
  }

  /** Back to draft (only while nothing has been received). */
  async markDraft(id: string) {
    const o = await this.prisma.supplierOrder.findUnique({
      where: { id },
      include: { _count: { select: { receipts: true } } },
    });
    if (!o) throw new NotFoundException("Supplier order not found");
    if (o._count.receipts > 0) throw new BadRequestException("Deliveries are already recorded on this order");
    await this.prisma.supplierOrder.update({ where: { id }, data: { status: "DRAFT", orderedAt: null } });
    return this.findOne(id);
  }

  /** Deletes a draft; its requests become free to order again. */
  async remove(id: string) {
    const o = await this.prisma.supplierOrder.findUnique({ where: { id } });
    if (!o) throw new NotFoundException("Supplier order not found");
    if (o.status !== "DRAFT") throw new BadRequestException("Only a draft can be deleted");
    await this.prisma.supplierOrder.delete({ where: { id } }); // uniforms: SetNull
    return { success: true };
  }

  /**
   * Records one delivery batch: what arrived per size (sizes that weren't
   * ordered are allowed — they show as extra). This updates the order only;
   * handing uniforms to players and their payments are separate actions.
   */
  async receive(id: string, dto: SupplierReceiptDto) {
    const o = await this.prisma.supplierOrder.findUnique({ where: { id } });
    if (!o) throw new NotFoundException("Supplier order not found");
    if (o.status !== "ORDERED") throw new BadRequestException("Mark the order as sent to the supplier first");
    const merged = new Map<string, number>();
    for (const l of dto.lines) {
      if (l.quantity <= 0) continue;
      merged.set(sizeKey(l.size), (merged.get(sizeKey(l.size)) ?? 0) + l.quantity);
    }
    if (merged.size === 0) throw new BadRequestException("Enter at least one quantity that arrived");
    await this.prisma.supplierReceipt.create({
      data: {
        orderId: id,
        receivedAt: dto.receivedAt ? toDateOnly(dto.receivedAt) : todayDate(),
        note: dto.note ?? null,
        lines: { create: Array.from(merged.entries()).map(([size, quantity]) => ({ size, quantity })) },
      },
    });
    return this.findOne(id);
  }

  /** Removes a delivery recorded by mistake. */
  async removeReceipt(id: string, receiptId: string) {
    const res = await this.prisma.supplierReceipt.deleteMany({ where: { id: receiptId, orderId: id } });
    if (res.count === 0) throw new NotFoundException("Delivery not found");
    return this.findOne(id);
  }
}
