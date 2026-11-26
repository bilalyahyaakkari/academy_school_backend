import { Injectable, NotFoundException, ConflictException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { serialize } from "../common/serialize";
import type { GroupDto } from "../common/schemas";
import { FeeService } from "../billing/fee.service";

@Injectable()
export class GroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fees: FeeService,
  ) {}

  async list() {
    const groups = await this.prisma.group.findMany({
      orderBy: { name: "asc" },
      // Count only students who are still here — archived ones have left.
      include: { _count: { select: { students: { where: { archived: false } } } } },
    });
    return serialize(groups);
  }

  async findOne(id: string) {
    const group = await this.prisma.group.findUnique({
      where: { id },
      include: {
        students: {
          where: { archived: false },
          orderBy: { fullName: "asc" },
        },
      },
    });
    if (!group) throw new NotFoundException("Group not found");
    return serialize(group);
  }

  async create(dto: GroupDto) {
    const g = await this.prisma.group.create({
      data: {
        name: dto.name,
        minAge: dto.minAge ?? null,
        maxAge: dto.maxAge ?? null,
        schedule: dto.schedule,
        monthlyFee: dto.monthlyFee,
        maxCapacity: dto.maxCapacity ?? null,
        coachName: dto.coachName ?? null,
      },
    });
    return serialize(g);
  }

  async update(id: string, dto: GroupDto) {
    await this.assertExists(id);
    const g = await this.prisma.group.update({
      where: { id },
      data: {
        name: dto.name,
        minAge: dto.minAge ?? null,
        maxAge: dto.maxAge ?? null,
        schedule: dto.schedule,
        monthlyFee: dto.monthlyFee,
        maxCapacity: dto.maxCapacity ?? null,
        coachName: dto.coachName ?? null,
      },
    });

    // Group fee changed → re-price this group's students' untouched invoices
    // from the current month on (siblings included). See FeeService.
    const members = await this.prisma.student.findMany({
      where: { groupId: id },
      select: { id: true },
    });
    await this.fees.repriceUnpaid(members.map((m) => m.id));

    return serialize(g);
  }

  async remove(id: string) {
    await this.assertExists(id);
    const count = await this.prisma.student.count({
      where: { groupId: id, archived: false },
    });
    if (count > 0) {
      throw new ConflictException(
        `Group has ${count} student(s). Reassign them before deleting.`,
      );
    }
    // Deleting a group would cascade-delete its attendance checklists, so a
    // group with attendance history can't be deleted.
    const sessions = await this.prisma.attendanceSession.count({ where: { groupId: id } });
    if (sessions > 0) {
      throw new ConflictException(
        `Group has ${sessions} attendance checklist(s). Deleting it would erase that history.`,
      );
    }
    // Archived students still pointing here simply lose the link (SetNull).
    await this.prisma.group.delete({ where: { id } });
    return { success: true };
  }

  private async assertExists(id: string) {
    const exists = await this.prisma.group.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException("Group not found");
  }
}
