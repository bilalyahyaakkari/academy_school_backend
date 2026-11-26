import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { RosterService } from "../roster/roster.service";
import { serialize } from "../common/serialize";
import type { StudentDto, ImportStudentsDto, BulkDeleteDto } from "../common/schemas";
import type { Prisma } from "@prisma/client";
import { FeeService } from "../billing/fee.service";
import { currentMonth, ordinal, todayDate } from "../common/dates";
import { toDateOnly, ymd } from "../common/schedule";
import { randomUUID } from "node:crypto";
import { normalizeArabic } from "../common/arabic";

export type ListStudentsFilter = {
  q?: string;
  groupId?: string | "none";
  /**
   * "exclude" (default) hides archived students.
   * "only" returns ONLY archived students (the archive view).
   * "include" returns both.
   */
  archived?: "exclude" | "only" | "include";
};

@Injectable()
export class StudentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly roster: RosterService,
    private readonly fees: FeeService,
  ) {}

  async list(filter: ListStudentsFilter) {
    const where: Prisma.StudentWhereInput = {};
    if (filter.groupId === "none") where.groupId = null;
    else if (filter.groupId) where.groupId = filter.groupId;

    // Default: hide archived. Callers can opt in.
    if (filter.archived === "only") where.archived = true;
    else if (filter.archived !== "include") where.archived = false;

    let students = await this.prisma.student.findMany({
      where,
      orderBy: { fullName: "asc" },
      include: { group: { select: { id: true, name: true } } },
    });

    // Search name / school / address / phone with Arabic spelling normalised
    // (أ/إ/ا, ة/ه, ى/ي, diacritics), which a plain SQL `contains` can't do.
    // Done in memory: an academy has hundreds of students, not millions.
    const q = filter.q?.trim();
    if (q) {
      const needle = normalizeArabic(q);
      const digits = q.replace(/\D/g, "");
      students = students.filter(
        (s) =>
          normalizeArabic(s.fullName).includes(needle) ||
          (s.school && normalizeArabic(s.school).includes(needle)) ||
          (s.address && normalizeArabic(s.address).includes(needle)) ||
          (digits.length >= 3 && s.phoneNumber?.replace(/\D/g, "").includes(digits)),
      );
    }
    return serialize(students);
  }

  async findOne(id: string) {
    const student = await this.prisma.student.findUnique({
      where: { id },
      include: {
        group: true,
        payments: { orderBy: [{ year: "desc" }, { month: "desc" }] },
      },
    });
    if (!student) throw new NotFoundException("Student not found");
    const siblings = student.familyId
      ? await this.prisma.student.findMany({
          where: { familyId: student.familyId, id: { not: id } },
          orderBy: { fullName: "asc" },
          select: {
            id: true,
            fullName: true,
            archived: true,
            group: { select: { id: true, name: true } },
          },
        })
      : [];
    return serialize({ ...student, siblings });
  }

  // ---------- Siblings ----------

  /**
   * Students who look like siblings of this one: same parent phone number
   * (compared on the last 8 digits, so "+961 70…" matches "70…"), not yet
   * linked to the same family.
   */
  async siblingSuggestions(id: string) {
    const me = await this.prisma.student.findUnique({
      where: { id },
      select: { phoneNumber: true, familyId: true },
    });
    if (!me) throw new NotFoundException("Student not found");
    const key = (me.phoneNumber ?? "").replace(/\D/g, "").slice(-8);
    if (key.length < 7) return [];
    const candidates = await this.prisma.student.findMany({
      where: {
        id: { not: id },
        phoneNumber: { not: null },
        ...(me.familyId ? { OR: [{ familyId: null }, { familyId: { not: me.familyId } }] } : {}),
      },
      select: {
        id: true,
        fullName: true,
        phoneNumber: true,
        archived: true,
        group: { select: { id: true, name: true } },
      },
    });
    return serialize(
      candidates.filter((c) => (c.phoneNumber ?? "").replace(/\D/g, "").slice(-8) === key),
    );
  }

  /**
   * Everything the Families page needs in one call:
   *   families     — existing families (2+ members), current students first
   *   suggestions  — current students sharing a parent phone (last 8 digits)
   *                  who aren't all in one family yet
   *   students     — every current student, for manual linking
   */
  async familiesOverview() {
    const students = await this.prisma.student.findMany({
      where: { archived: false },
      orderBy: { fullName: "asc" },
      select: {
        id: true,
        fullName: true,
        phoneNumber: true,
        familyId: true,
        archived: true,
        group: { select: { id: true, name: true } },
      },
    });
    // Families can include students who left; fetch those members too.
    const famIds = Array.from(
      new Set(students.map((s) => s.familyId).filter((f): f is string => !!f)),
    );
    const leftMembers = famIds.length
      ? await this.prisma.student.findMany({
          where: { archived: true, familyId: { in: famIds } },
          select: {
            id: true,
            fullName: true,
            phoneNumber: true,
            familyId: true,
            archived: true,
            group: { select: { id: true, name: true } },
          },
        })
      : [];

    const byFamily = new Map<string, typeof students>();
    for (const s of [...students, ...leftMembers]) {
      if (!s.familyId) continue;
      byFamily.set(s.familyId, [...(byFamily.get(s.familyId) ?? []), s]);
    }
    const families = Array.from(byFamily.entries())
      .filter(([, m]) => m.length > 1)
      .map(([familyId, members]) => ({
        familyId,
        members: members.sort((a, b) => a.fullName.localeCompare(b.fullName)),
      }))
      .sort((a, b) => a.members[0].fullName.localeCompare(b.members[0].fullName));

    const phoneKey = (p: string | null) => (p ?? "").replace(/\D/g, "").slice(-8);
    const byPhone = new Map<string, typeof students>();
    for (const s of students) {
      const k = phoneKey(s.phoneNumber);
      if (k.length < 7) continue;
      byPhone.set(k, [...(byPhone.get(k) ?? []), s]);
    }
    const suggestions = Array.from(byPhone.entries())
      .filter(([, m]) => {
        if (m.length < 2) return false;
        const fams = new Set(m.map((s) => s.familyId ?? `solo:${s.id}`));
        return fams.size > 1; // not already one family
      })
      .map(([phone, members]) => ({ phone, members }));

    return serialize({ families, suggestions, students });
  }

  /** Links all these students into one family (merging any existing ones). */
  async linkFamily(studentIds: string[]) {
    const ids = Array.from(new Set(studentIds));
    if (ids.length < 2) throw new BadRequestException("Pick at least two students");
    const rows = await this.prisma.student.findMany({
      where: { id: { in: ids } },
      select: { id: true, familyId: true },
    });
    if (rows.length !== ids.length) throw new NotFoundException("Student not found");
    const existing = Array.from(
      new Set(rows.map((r) => r.familyId).filter((f): f is string => !!f)),
    );
    const familyId = existing[0] ?? randomUUID();
    await this.prisma.student.updateMany({
      where: {
        OR: [
          { id: { in: ids } },
          ...(existing.length > 1 ? [{ familyId: { in: existing.slice(1) } }] : []),
        ],
      },
      data: { familyId },
    });
    await this.fees.repriceUnpaid(ids);
    return { familyId, linked: ids.length };
  }

  /** Links two students as siblings (merging their families if both had one). */
  async linkSibling(id: string, siblingId: string) {
    if (id === siblingId) throw new BadRequestException("A student can't be their own sibling");
    const [a, b] = await Promise.all([
      this.prisma.student.findUnique({ where: { id }, select: { id: true, familyId: true } }),
      this.prisma.student.findUnique({ where: { id: siblingId }, select: { id: true, familyId: true } }),
    ]);
    if (!a || !b) throw new NotFoundException("Student not found");
    const familyId = a.familyId ?? b.familyId ?? randomUUID();
    const merge = [a.familyId, b.familyId].filter((f): f is string => !!f && f !== familyId);
    await this.prisma.student.updateMany({
      where: { OR: [{ id: { in: [a.id, b.id] } }, ...(merge.length ? [{ familyId: { in: merge } }] : [])] },
      data: { familyId },
    });
    await this.fees.repriceUnpaid([a.id, b.id]);
    return this.findOne(id);
  }

  /** Takes a student out of their family. A family of one is dissolved. */
  async unlinkSibling(id: string) {
    const me = await this.prisma.student.findUnique({ where: { id }, select: { familyId: true } });
    if (!me) throw new NotFoundException("Student not found");
    if (!me.familyId) return this.findOne(id);
    const others = await this.prisma.student.findMany({
      where: { familyId: me.familyId, id: { not: id } },
      select: { id: true },
    });
    await this.prisma.student.update({ where: { id }, data: { familyId: null } });
    if (others.length === 1) {
      await this.prisma.student.update({ where: { id: others[0].id }, data: { familyId: null } });
    }
    await this.fees.repriceUnpaid([id, ...others.map((o) => o.id)]);
    return this.findOne(id);
  }

  async create(dto: StudentDto) {
    // The month they join: the month they start in — or the current month if
    // the start date is in the past (a roster can't be back-dated).
    const start = dto.trainingStartDate ? toDateOnly(dto.trainingStartDate) : todayDate();
    const cur = currentMonth();
    const startYm = { year: start.getUTCFullYear(), month: start.getUTCMonth() + 1 };
    const joinYm =
      ordinal(startYm.year, startYm.month) >= ordinal(cur.year, cur.month) ? startYm : cur;

    const student = await this.prisma.student.create({
      data: {
        fullName: dto.fullName,
        dateOfBirth: new Date(dto.dateOfBirth),
        address: dto.address ?? null,
        school: dto.school ?? null,
        phoneNumber: dto.phoneNumber ?? null,
        groupId: dto.groupId ?? null,
        isActive: true,
        monthlyFee: dto.monthlyFee ?? null,
        notes: dto.notes ?? null,
        trainingStartDate: start,
      },
    });
    await this.roster.enrollMonth(student.id, student.groupId, joinYm.year, joinYm.month);

    // Started mid-month with a prorated / manual first-month amount: create
    // that month's invoice now, locked, so it's never re-priced automatically.
    // FULL (or a start in a past month) → the normal invoice run bills it.
    const fm = dto.firstMonth;
    const startsInJoinMonth = startYm.year === joinYm.year && startYm.month === joinYm.month;
    if (fm && fm.mode !== "FULL" && fm.amount !== undefined && startsInJoinMonth) {
      let pricingNote = "Manual first-month amount";
      if (fm.mode === "PRORATED") {
        const q = await this.firstMonthQuote({
          startDate: ymd(start),
          groupId: student.groupId ?? undefined,
          monthlyFee: dto.monthlyFee ?? undefined,
          studentId: student.id,
        });
        pricingNote = `First month: ${q.monthlyFee} × ${q.remaining}/${q.total} sessions`;
      }
      await this.prisma.payment.upsert({
        where: {
          studentId_month_year: { studentId: student.id, month: joinYm.month, year: joinYm.year },
        },
        create: {
          studentId: student.id,
          year: joinYm.year,
          month: joinYm.month,
          amount: fm.amount,
          locked: true,
          pricingNote,
          status: fm.amount <= 0 ? "PAID" : "UNPAID",
        },
        update: {},
      });
    }
    return serialize(student);
  }

  /**
   * Suggested first-month fee for a student starting on `startDate`:
   *   fee × sessions left (from the start date to month end) ÷ sessions that month
   * `fee` is the student's monthly price under the normal rules (override >
   * group > default; the sibling discount applied once, for an existing
   * student). Sessions: the group's real training days — cancelled ones
   * excluded, a rescheduled one counted once on its actual date. With no
   * sessions that month there's no suggestion (enter the amount by hand).
   */
  async firstMonthQuote(opts: {
    startDate: string;
    groupId?: string;
    monthlyFee?: number;
    studentId?: string;
  }) {
    const start = toDateOnly(opts.startDate);
    const year = start.getUTCFullYear();
    const month = start.getUTCMonth() + 1;

    let monthlyFee: number;
    if (opts.studentId) {
      const priced = await this.fees.priceMonth(year, month, [opts.studentId]);
      monthlyFee = priced.get(opts.studentId)?.amount ?? 0;
    } else if (opts.monthlyFee !== undefined) {
      monthlyFee = opts.monthlyFee;
    } else {
      const [group, settings] = await Promise.all([
        opts.groupId
          ? this.prisma.group.findUnique({ where: { id: opts.groupId }, select: { monthlyFee: true } })
          : null,
        this.prisma.settings.findUnique({ where: { id: "singleton" }, select: { defaultFee: true } }),
      ]);
      monthlyFee = group ? Number(group.monthlyFee) : Number(settings?.defaultFee ?? 0);
    }

    const sessions = opts.groupId ? await this.fees.monthOccurrences(opts.groupId, year, month) : [];
    const startKey = ymd(start);
    const remaining = sessions.filter((d) => d >= startKey).length;
    const total = sessions.length;
    const suggested = total > 0 ? Math.round(((monthlyFee * remaining) / total) * 100) / 100 : null;
    return serialize({
      startDate: start,
      year,
      month,
      monthlyFee,
      total,
      remaining,
      suggested,
      /** Starting after the first session of the month. */
      midMonth: total > 0 && remaining < total,
      sessions,
    });
  }

  async update(id: string, dto: StudentDto) {
    await this.assertExists(id);
    const student = await this.prisma.student.update({
      where: { id },
      data: {
        fullName: dto.fullName,
        dateOfBirth: new Date(dto.dateOfBirth),
        // Only touch address / school when the caller actually sent them, so a
        // form that doesn't show those fields can't wipe them.
        ...(dto.address !== undefined ? { address: dto.address || null } : {}),
        ...(dto.school !== undefined ? { school: dto.school || null } : {}),
        phoneNumber: dto.phoneNumber ?? null,
        groupId: dto.groupId ?? null,
        monthlyFee: dto.monthlyFee ?? null,
        notes: dto.notes ?? null,
        ...(dto.trainingStartDate ? { trainingStartDate: toDateOnly(dto.trainingStartDate) } : {}),
      },
      include: { group: { select: { monthlyFee: true } } },
    });

    // Reflect the new effective fee on this student's UNPAID invoices for the
    // current month onwards. Past months are history and keep the fee that was
    // in force then; PAID / PARTIAL invoices are never touched.
    await this.syncUnpaidInvoicesToCurrentFee(student.id);

    // Keep the roster's group snapshot current from this month forward. Past
    // months keep the group the student actually trained with.
    await this.roster.syncGroupSnapshot(student.id, student.groupId);

    return serialize(student);
  }

  /**
   * Moves a student to another group (null = no group). Same side effects as a
   * full edit: unpaid invoices from this month on follow the new group's fee
   * (unless the student has a fee override), and the roster's group snapshot is
   * updated from this month on.
   */
  async changeGroup(id: string, groupId: string | null) {
    await this.assertExists(id);
    if (groupId) {
      const g = await this.prisma.group.findUnique({ where: { id: groupId }, select: { id: true } });
      if (!g) throw new NotFoundException("Group not found");
    }
    const student = await this.prisma.student.update({
      where: { id },
      data: { groupId },
      include: { group: { select: { id: true, name: true } } },
    });
    await this.syncUnpaidInvoicesToCurrentFee(id);
    await this.roster.syncGroupSnapshot(id, groupId);
    return serialize(student);
  }

  /**
   * Re-prices this student's (and their siblings') untouched invoices from
   * the current month onwards. See FeeService.
   */
  private async syncUnpaidInvoicesToCurrentFee(studentId: string) {
    await this.fees.repriceUnpaid([studentId]);
  }

  /**
   * Archive = the student has left.
   *
   * This only affects what comes NEXT: months after the current one are dropped
   * from the roster so they're no longer carried forward or invoiced. The
   * current month and every past month keep them, because they really were
   * there — that history (and any balance they still owe) stays visible.
   *
   * Un-archiving puts them back on the current month's roster.
   */
  async setArchived(id: string, archived: boolean) {
    await this.assertExists(id);
    const updated = await this.prisma.student.update({
      where: { id },
      data: {
        archived,
        archivedAt: archived ? new Date() : null,
        // "Active / inactive" is retired; keep the legacy column consistent.
        isActive: true,
      },
    });

    if (archived) {
      await this.roster.dropFutureMonths(id);
    } else {
      await this.roster.enrollCurrentMonth(id, updated.groupId);
    }

    return serialize(updated);
  }

  async remove(id: string) {
    await this.assertExists(id);
    await this.prisma.student.delete({ where: { id } });
    return { success: true };
  }

  async bulkDelete(dto: BulkDeleteDto) {
    // Cascade on Payment.studentId removes their payment history too.
    const result = await this.prisma.student.deleteMany({
      where: { id: { in: dto.ids } },
    });
    return { deleted: result.count };
  }

  /**
   * Bulk-import students. Each row is created independently inside the same
   * transaction so a single bad row doesn't roll back the whole batch — the
   * frontend then surfaces per-row errors.
   */
  async importMany(dto: ImportStudentsDto) {
    const created: { row: number; id: string; fullName: string }[] = [];
    const errors: { row: number; fullName: string; error: string }[] = [];

    // Validate group IDs upfront so we don't make N round-trips.
    const groupIds = Array.from(
      new Set(dto.students.map((s) => s.groupId).filter((g): g is string => !!g)),
    );
    const validGroupIds = new Set(
      (
        await this.prisma.group.findMany({
          where: { id: { in: groupIds } },
          select: { id: true },
        })
      ).map((g) => g.id),
    );

    for (let i = 0; i < dto.students.length; i++) {
      const s = dto.students[i];
      try {
        if (s.groupId && !validGroupIds.has(s.groupId)) {
          throw new Error(`Group not found`);
        }
        const student = await this.prisma.student.create({
          data: {
            fullName: s.fullName,
            dateOfBirth: new Date(s.dateOfBirth),
            address: s.address ?? null,
            school: s.school ?? null,
            phoneNumber: s.phoneNumber ?? null,
            groupId: s.groupId ?? null,
            isActive: true,
            monthlyFee: s.monthlyFee ?? null,
            notes: s.notes ?? null,
          },
        });
        await this.roster.enrollCurrentMonth(student.id, student.groupId);
        created.push({ row: i + 2, id: student.id, fullName: student.fullName });
      } catch (e) {
        errors.push({
          row: i + 2, // +2 = 1-indexed + header row
          fullName: s.fullName,
          error: e instanceof Error ? e.message : "Failed to create",
        });
      }
    }

    return { created: created.length, failed: errors.length, errors };
  }

  private async assertExists(id: string) {
    const exists = await this.prisma.student.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException("Student not found");
  }
}
