import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { StudentsService } from "../students/students.service";
import { serialize } from "../common/serialize";
import type { TrialConvertDto, TrialDto } from "../common/schemas";

function toDateOnly(input: string): Date {
  const [y, m, d] = input.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

const include = {
  group: { select: { id: true, name: true } },
  student: { select: { id: true, fullName: true } },
} satisfies Prisma.TrialInclude;

/**
 * Trial sessions: a child comes to try a group before signing up. They are
 * NOT students — no roster, no invoices — until converted.
 */
@Injectable()
export class TrialsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly students: StudentsService,
  ) {}

  async list(filter: { status?: string; from?: string; to?: string }) {
    const where: Prisma.TrialWhereInput = {};
    if (filter.status) {
      const statuses = filter.status.split(",").filter((s) =>
        ["SCHEDULED", "ATTENDED", "NO_SHOW", "JOINED", "DECLINED"].includes(s),
      ) as Prisma.EnumTrialStatusFilter["in"];
      if (statuses && statuses.length > 0) where.status = { in: statuses };
    }
    if (filter.from || filter.to) {
      where.trialDate = {
        ...(filter.from ? { gte: toDateOnly(filter.from) } : {}),
        ...(filter.to ? { lte: toDateOnly(filter.to) } : {}),
      };
    }
    const rows = await this.prisma.trial.findMany({
      where,
      orderBy: [{ trialDate: "desc" }, { createdAt: "desc" }],
      include,
      take: 500,
    });
    return serialize(rows);
  }

  async findOne(id: string) {
    const t = await this.prisma.trial.findUnique({ where: { id }, include });
    if (!t) throw new NotFoundException("Trial not found");
    return serialize(t);
  }

  private async assertGroup(groupId: string | null | undefined) {
    if (!groupId) return;
    const g = await this.prisma.group.findUnique({ where: { id: groupId }, select: { id: true } });
    if (!g) throw new NotFoundException("Group not found");
  }

  async create(dto: TrialDto) {
    await this.assertGroup(dto.groupId);
    const t = await this.prisma.trial.create({
      data: {
        fullName: dto.fullName,
        phoneNumber: dto.phoneNumber ?? null,
        dateOfBirth: dto.dateOfBirth ? toDateOnly(dto.dateOfBirth) : null,
        groupId: dto.groupId ?? null,
        trialDate: toDateOnly(dto.trialDate),
        status: dto.status && dto.status !== "JOINED" ? dto.status : "SCHEDULED",
        notes: dto.notes ?? null,
      },
      include,
    });
    return serialize(t);
  }

  async update(id: string, dto: TrialDto) {
    const cur = await this.prisma.trial.findUnique({ where: { id }, select: { status: true } });
    if (!cur) throw new NotFoundException("Trial not found");
    await this.assertGroup(dto.groupId);
    const t = await this.prisma.trial.update({
      where: { id },
      data: {
        fullName: dto.fullName,
        phoneNumber: dto.phoneNumber ?? null,
        dateOfBirth: dto.dateOfBirth ? toDateOnly(dto.dateOfBirth) : null,
        groupId: dto.groupId ?? null,
        trialDate: toDateOnly(dto.trialDate),
        // "Joined" is only ever set by converting.
        ...(dto.status && dto.status !== "JOINED" && cur.status !== "JOINED"
          ? { status: dto.status }
          : {}),
        notes: dto.notes ?? null,
      },
      include,
    });
    return serialize(t);
  }

  async setStatus(id: string, status: "SCHEDULED" | "ATTENDED" | "NO_SHOW" | "DECLINED") {
    const cur = await this.prisma.trial.findUnique({ where: { id }, select: { status: true } });
    if (!cur) throw new NotFoundException("Trial not found");
    if (cur.status === "JOINED") {
      throw new BadRequestException("This child already joined as a student");
    }
    const t = await this.prisma.trial.update({ where: { id }, data: { status }, include });
    return serialize(t);
  }

  /**
   * Turns the trial into a real student (enrolled in the current month like
   * any new student) and marks the trial as joined.
   */
  async convert(id: string, dto: TrialConvertDto) {
    const trial = await this.prisma.trial.findUnique({ where: { id } });
    if (!trial) throw new NotFoundException("Trial not found");
    if (trial.status === "JOINED" && trial.studentId) {
      throw new BadRequestException("This child already joined as a student");
    }
    const groupId = dto.groupId !== undefined ? dto.groupId : trial.groupId;
    await this.assertGroup(groupId);

    const student = await this.students.create({
      fullName: dto.fullName ?? trial.fullName,
      dateOfBirth: dto.dateOfBirth,
      phoneNumber: dto.phoneNumber ?? trial.phoneNumber ?? undefined,
      groupId: groupId ?? null,
      monthlyFee: dto.monthlyFee ?? null,
      isActive: true,
      notes: trial.notes ?? undefined,
      trainingStartDate: dto.trainingStartDate,
      firstMonth: dto.firstMonth,
    });
    const t = await this.prisma.trial.update({
      where: { id },
      data: { status: "JOINED", studentId: student.id },
      include,
    });
    return serialize({ trial: t, studentId: student.id });
  }

  async remove(id: string) {
    const res = await this.prisma.trial.deleteMany({ where: { id } });
    if (res.count === 0) throw new NotFoundException("Trial not found");
    return { success: true };
  }
}
