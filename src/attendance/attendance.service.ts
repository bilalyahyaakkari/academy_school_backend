import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { RosterService } from "../roster/roster.service";
import { serialize } from "../common/serialize";
import { overlaps, slotsOn, ymd } from "../common/schedule";
import type {
  AttendanceCancelDto,
  AttendanceGuestDto,
  AttendanceRescheduleDto,
  AttendanceDaySaveDto,
  AttendanceSaveDto,
  AttendanceSessionDto,
} from "../common/schemas";

/** "YYYY-MM-DD" (or any ISO string) → UTC midnight, so @db.Date never shifts. */
function toDateOnly(input: string): Date {
  const [y, m, d] = input.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function monthRange(year: number, month: number) {
  return {
    gte: new Date(Date.UTC(year, month - 1, 1)),
    lt: new Date(Date.UTC(year, month, 1)),
  };
}

type GroupRef = { id: string; name: string };

const normCoach = (c: string | null | undefined) => (c ?? "").trim().toLowerCase();

function ymOf(date: Date) {
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

/**
 * Attendance checklists. One checklist = one group on one day.
 *
 * Who appears on a checklist comes from the monthly roster (RosterService), not
 * from the group's current members — so re-opening September's checklists still
 * shows September's students even after people have joined or left since.
 */
@Injectable()
export class AttendanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly roster: RosterService,
  ) {}

  /** Students on this group's roster for this month, alphabetical. */
  private async rosterStudents(groupId: string, year: number, month: number) {
    await this.roster.ensureSeeded(year, month);
    const rows = await this.prisma.enrollment.findMany({
      where: { year, month, groupId },
      select: {
        studentId: true,
        student: { select: { id: true, fullName: true, phoneNumber: true } },
      },
    });
    return rows
      .map((r) => r.student)
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  /** Landing page: one card per group for the chosen month. */
  async overview(year: number, month: number) {
    await this.roster.ensureSeeded(year, month);

    const groups = await this.prisma.group.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true, coachName: true, schedule: true },
    });

    const sessions = await this.prisma.attendanceSession.findMany({
      where: { date: monthRange(year, month) },
      orderBy: { date: "desc" },
      select: {
        id: true,
        groupId: true,
        date: true,
        cancelled: true,
        // Guests visit; they don't count toward the group's own rate.
        _count: { select: { records: { where: { isGuest: false } } } },
        records: { where: { present: true, isGuest: false }, select: { id: true } },
      },
    });

    const enrollments = await this.prisma.enrollment.groupBy({
      by: ["groupId"],
      where: { year, month },
      _count: { _all: true },
    });
    const rosterCount = new Map(
      enrollments.map((e) => [e.groupId ?? "", e._count._all]),
    );

    const cards = groups.map((g) => {
      // A checklist that was opened but never saved has no records — it isn't
      // a session that happened, so it doesn't count.
      // Cancelled sessions and checklists never saved didn't happen: they
      // don't count toward sessions, rates or "last session".
      const own = sessions.filter(
        (s) => s.groupId === g.id && !s.cancelled && s._count.records > 0,
      );
      const totalSlots = own.reduce((n, s) => n + s._count.records, 0);
      const totalPresent = own.reduce((n, s) => n + s.records.length, 0);
      return {
        groupId: g.id,
        groupName: g.name,
        coachName: g.coachName,
        schedule: g.schedule,
        studentCount: rosterCount.get(g.id) ?? 0,
        sessionCount: own.length,
        lastSessionDate: own[0]?.date ?? null,
        attendanceRate: totalSlots > 0 ? Math.round((totalPresent / totalSlots) * 100) : null,
      };
    });

    return serialize({ year, month, groups: cards });
  }

  /**
   * The month grid for one group: every checklist as a column, every student as
   * a row, plus how many times each student showed up this month.
   */
  async monthGrid(groupId: string, year: number, month: number) {
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
      select: { id: true, name: true, coachName: true, schedule: true },
    });
    if (!group) throw new NotFoundException("Group not found");

    const sessions = await this.prisma.attendanceSession.findMany({
      where: { groupId, date: monthRange(year, month) },
      orderBy: { date: "asc" },
      include: { records: { select: { studentId: true, present: true, isGuest: true } } },
    });

    const roster = await this.rosterStudents(groupId, year, month);
    // Players who only ever came as guests this month get a "guest" tag.
    const guestOnly = new Set<string>();
    {
      const flags = new Map<string, boolean>();
      for (const sess of sessions)
        for (const r of sess.records)
          flags.set(r.studentId, (flags.get(r.studentId) ?? true) && r.isGuest);
      for (const [sid, onlyGuest] of flags) if (onlyGuest) guestOnly.add(sid);
    }

    // Include anyone with a record this month even if they've since left the
    // roster — otherwise their attendance would silently vanish from the grid.
    const byId = new Map(roster.map((s) => [s.id, { ...s, onRoster: true }]));
    const strayIds = sessions
      .flatMap((s) => s.records.map((r) => r.studentId))
      .filter((id) => !byId.has(id));
    if (strayIds.length > 0) {
      const strays = await this.prisma.student.findMany({
        where: { id: { in: Array.from(new Set(strayIds)) } },
        select: { id: true, fullName: true, phoneNumber: true },
      });
      for (const s of strays) byId.set(s.id, { ...s, onRoster: false });
    }

    const students = Array.from(byId.values())
      .sort((a, b) => a.fullName.localeCompare(b.fullName))
      .map((s) => {
        const cells = sessions.map((sess) => {
          const rec = sess.records.find((r) => r.studentId === s.id);
          return {
            sessionId: sess.id,
            // null = this student wasn't on the checklist that day at all,
            // or the session was cancelled (never an absence).
            present: sess.cancelled ? null : rec ? rec.present : null,
          };
        });
        const presentCount = cells.filter((c) => c.present === true).length;
        return {
          studentId: s.id,
          fullName: s.fullName,
          phoneNumber: s.phoneNumber,
          onRoster: s.onRoster,
          isGuest: !s.onRoster && guestOnly.has(s.id),
          presentCount,
          absentCount: cells.filter((c) => c.present === false).length,
          cells,
        };
      });

    return serialize({
      group,
      year,
      month,
      sessions: sessions.map((s) => ({
        id: s.id,
        date: s.date,
        notes: s.notes,
        cancelled: s.cancelled,
        cancelReason: s.cancelReason,
        ...this.when(s, group.schedule),
        presentCount: s.records.filter((r) => r.present).length,
        totalCount: s.records.length,
      })),
      students,
      sessionCount: sessions.filter((s) => !s.cancelled).length,
    });
  }

  /** One checklist, with a row for every student who should be on it. */
  async getSession(id: string) {
    const session = await this.prisma.attendanceSession.findUnique({
      where: { id },
      include: {
        group: { select: { id: true, name: true, coachName: true, schedule: true } },
        records: { select: { studentId: true, present: true, isGuest: true } },
      },
    });
    if (!session) throw new NotFoundException("Checklist not found");

    const { year, month } = ymOf(session.date);
    const roster = await this.rosterStudents(session.groupId, year, month);

    const presentBy = new Map(session.records.map((r) => [r.studentId, r.present]));
    const guestIds = new Set(session.records.filter((r) => r.isGuest).map((r) => r.studentId));
    const byId = new Map(
      roster.map((s) => [s.id, { ...s, isGuest: false, homeGroup: null as GroupRef | null }]),
    );

    // Guests (players from another group, this session only) and students with
    // a record but no longer on the roster still show, so their mark can be
    // seen and corrected rather than orphaned.
    const extraIds = session.records.map((r) => r.studentId).filter((sid) => !byId.has(sid));
    if (extraIds.length > 0) {
      const extras = await this.prisma.student.findMany({
        where: { id: { in: extraIds } },
        select: {
          id: true,
          fullName: true,
          phoneNumber: true,
          group: { select: { id: true, name: true } },
        },
      });
      for (const s of extras) {
        byId.set(s.id, {
          id: s.id,
          fullName: s.fullName,
          phoneNumber: s.phoneNumber,
          isGuest: guestIds.has(s.id),
          homeGroup: guestIds.has(s.id) ? s.group : null,
        });
      }
    }

    // Guests listed after the group's own players.
    const students = Array.from(byId.values())
      .sort((a, b) => Number(a.isGuest) - Number(b.isGuest) || a.fullName.localeCompare(b.fullName))
      .map((s) => ({
        studentId: s.id,
        fullName: s.fullName,
        phoneNumber: s.phoneNumber,
        present: presentBy.get(s.id) ?? false,
        isGuest: s.isGuest,
        homeGroup: s.homeGroup,
      }));

    const when = this.when(session, session.group.schedule);
    const { schedule: _schedule, ...group } = session.group;
    void _schedule;
    return serialize({
      id: session.id,
      groupId: session.groupId,
      group,
      date: session.date,
      notes: session.notes,
      cancelled: session.cancelled,
      cancelReason: session.cancelReason,
      ...when,
      year,
      month,
      students,
      presentCount: students.filter((s) => s.present).length,
      // A checklist with zero saved records (guests aside) was never filled in.
      isNew: session.records.filter((r) => !r.isGuest).length === 0,
      trials: await this.trialsFor(session.groupId, when.actualDate),
    });
  }

  /**
   * When a session actually happens. `date` is its original day (its
   * identity); a reschedule sets movedToDate and/or times for this one session.
   */
  private when(
    session: {
      date: Date;
      movedToDate: Date | null;
      startTime: string | null;
      endTime: string | null;
      originalStart: string | null;
      originalEnd: string | null;
    },
    schedule: unknown,
  ) {
    const slot = slotsOn(schedule, session.date)[0] ?? null;
    const originalStart = session.originalStart ?? slot?.startTime ?? null;
    const originalEnd = session.originalEnd ?? slot?.endTime ?? null;
    const actualDate = session.movedToDate ?? session.date;
    const startTime = session.startTime ?? slot?.startTime ?? null;
    const endTime = session.endTime ?? slot?.endTime ?? null;
    const postponed = ymd(actualDate) !== ymd(session.date);
    return {
      originalDate: session.date,
      actualDate,
      startTime,
      endTime,
      originalStart,
      originalEnd,
      /** Moved to another day. */
      postponed,
      /** Moved at all (another day, or other times the same day). */
      rescheduled:
        postponed ||
        (session.startTime != null &&
          (session.startTime !== originalStart || session.endTime !== originalEnd)),
    };
  }

  /**
   * One group's checklist for one day, without creating anything. Same shape
   * as getSession, with `id: null` when nothing has been saved for that day.
   */
  async day(groupId: string, dateStr: string) {
    const date = toDateOnly(dateStr);
    const existing = await this.prisma.attendanceSession.findUnique({
      where: { groupId_date: { groupId, date } },
      select: { id: true },
    });
    if (existing) return this.getSession(existing.id);

    const found = await this.prisma.group.findUnique({
      where: { id: groupId },
      select: { id: true, name: true, coachName: true, schedule: true },
    });
    if (!found) throw new NotFoundException("Group not found");
    const { schedule, ...group } = found;
    const when = this.when(
      { date, movedToDate: null, startTime: null, endTime: null, originalStart: null, originalEnd: null },
      schedule,
    );

    const { year, month } = ymOf(date);
    const roster = await this.rosterStudents(groupId, year, month);
    return serialize({
      id: null,
      groupId,
      group,
      date,
      ...when,
      notes: null,
      year,
      month,
      students: roster.map((s) => ({
        studentId: s.id,
        fullName: s.fullName,
        phoneNumber: s.phoneNumber,
        present: false,
        isGuest: false,
        homeGroup: null,
      })),
      presentCount: 0,
      isNew: true,
      cancelled: false,
      cancelReason: null,
      trials: await this.trialsFor(groupId, date),
    });
  }

  /** Children coming to try this group on this day (shown on the checklist). */
  private async trialsFor(groupId: string, date: Date) {
    const trials = await this.prisma.trial.findMany({
      where: { groupId, trialDate: date },
      orderBy: { fullName: "asc" },
      select: { id: true, fullName: true, phoneNumber: true, status: true },
    });
    return serialize(trials);
  }

  /**
   * Cancels a group's session on a day (rain, holiday…). It's kept for the
   * record but never counts as anyone's absence or in attendance rates.
   */
  async cancelDay(dto: AttendanceCancelDto) {
    const { id } = await this.createSession({ groupId: dto.groupId, date: dto.date, notes: undefined });
    await this.prisma.attendanceSession.update({
      where: { id },
      data: { cancelled: true, cancelReason: dto.reason ?? null },
    });
    return this.getSession(id);
  }

  /** Undoes a cancellation. */
  async uncancelDay(groupId: string, dateStr: string) {
    const date = toDateOnly(dateStr);
    const s = await this.prisma.attendanceSession.findUnique({
      where: { groupId_date: { groupId, date } },
      select: { id: true, _count: { select: { records: true } } },
    });
    if (!s) throw new NotFoundException("Checklist not found");
    await this.prisma.attendanceSession.update({
      where: { id: s.id },
      data: { cancelled: false, cancelReason: null },
    });
    return this.getSession(s.id);
  }

  /** Saves a group's checklist for a day, creating the session on first save. */
  async saveDay(dto: AttendanceDaySaveDto) {
    const { id } = await this.createSession({ groupId: dto.groupId, date: dto.date, notes: undefined });
    const res = await this.saveSession(id, { records: dto.records, notes: dto.notes });
    return { id, ...res };
  }

  /**
   * Opens the checklist for a group on a day. One per group per day: asking
   * twice returns the same one instead of creating a duplicate.
   *
   * Everyone starts unchecked — you tick the students who showed up.
   */
  async createSession(dto: AttendanceSessionDto) {
    const date = toDateOnly(dto.date);
    const group = await this.prisma.group.findUnique({
      where: { id: dto.groupId },
      select: { id: true },
    });
    if (!group) throw new NotFoundException("Group not found");

    const existing = await this.prisma.attendanceSession.findUnique({
      where: { groupId_date: { groupId: dto.groupId, date } },
      select: { id: true },
    });
    if (existing) return { id: existing.id, created: false };

    try {
      const session = await this.prisma.attendanceSession.create({
        data: { groupId: dto.groupId, date, notes: dto.notes ?? null },
      });
      return { id: session.id, created: true };
    } catch (e) {
      // Double-click / two devices: the other request created it first.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const again = await this.prisma.attendanceSession.findUnique({
          where: { groupId_date: { groupId: dto.groupId, date } },
          select: { id: true },
        });
        if (again) return { id: again.id, created: false };
      }
      throw e;
    }
  }

  /** Saves the ticked boxes. Records are upserted so re-saving just corrects. */
  async saveSession(id: string, dto: AttendanceSaveDto) {
    const session = await this.prisma.attendanceSession.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!session) throw new NotFoundException("Checklist not found");

    const ids = Array.from(new Set(dto.records.map((r) => r.studentId)));
    const known = await this.prisma.student.count({ where: { id: { in: ids } } });
    if (known !== ids.length) {
      throw new BadRequestException("Some students on this checklist no longer exist");
    }

    await this.prisma.$transaction([
      ...dto.records.map((r) =>
        this.prisma.attendanceRecord.upsert({
          where: { sessionId_studentId: { sessionId: id, studentId: r.studentId } },
          create: { sessionId: id, studentId: r.studentId, present: r.present },
          update: { present: r.present },
        }),
      ),
      this.prisma.attendanceSession.update({
        where: { id },
        // Taking attendance means the session happened after all.
        data: { notes: dto.notes ?? null, cancelled: false, cancelReason: null },
      }),
    ]);

    return {
      saved: dto.records.length,
      presentCount: dto.records.filter((r) => r.present).length,
    };
  }

  async deleteSession(id: string) {
    const res = await this.prisma.attendanceSession.deleteMany({ where: { id } });
    if (res.count === 0) throw new NotFoundException("Checklist not found");
    return { success: true };
  }

  /** Per-student attendance for a month across every group. */
  async studentMonth(studentId: string, year: number, month: number) {
    const records = await this.prisma.attendanceRecord.findMany({
      where: { studentId, session: { date: monthRange(year, month), cancelled: false } },
      include: {
        session: {
          select: {
            id: true,
            date: true,
            movedToDate: true,
            group: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { session: { date: "asc" } },
    });

    return serialize({
      year,
      month,
      sessions: records.map((r) => ({
        sessionId: r.session.id,
        date: r.session.movedToDate ?? r.session.date,
        group: r.session.group,
        present: r.present,
        /** Joined another group's session as a guest. */
        isGuest: r.isGuest,
      })),
      presentCount: records.filter((r) => r.present).length,
      totalCount: records.length,
    });
  }

  // ---------- Day agenda (sessions happening on a date) ----------

  /**
   * Every session happening on `date`, in time order:
   *   regular   — a weekly slot of the group (possibly at other times today)
   *   postponed — a weekly slot moved to another day (shown, not taken)
   *   moved-in  — a session from another day rescheduled to this date
   * Ad-hoc checklists (a day with no weekly slot) appear as regular.
   */
  async agenda(dateStr: string) {
    const date = toDateOnly(dateStr);
    const groups = await this.prisma.group.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true, coachName: true, schedule: true },
    });
    const sessionSelect = {
      id: true,
      groupId: true,
      date: true,
      movedToDate: true,
      startTime: true,
      endTime: true,
      originalStart: true,
      originalEnd: true,
      cancelled: true,
      cancelReason: true,
      records: { select: { present: true, isGuest: true } },
    } as const;
    const own = await this.prisma.attendanceSession.findMany({
      where: { date },
      select: sessionSelect,
    });
    const movedIn = await this.prisma.attendanceSession.findMany({
      where: { movedToDate: date, NOT: { date } },
      select: sessionSelect,
    });
    const ownBy = new Map(own.map((s) => [s.groupId, s]));
    const groupBy = new Map(groups.map((g) => [g.id, g]));

    const counts = (s: (typeof own)[number] | undefined) => {
      const mine = (s?.records ?? []).filter((r) => !r.isGuest);
      return {
        saved: mine.length > 0,
        presentCount: (s?.records ?? []).filter((r) => r.present).length,
        totalCount: (s?.records ?? []).length,
      };
    };

    type Entry = {
      kind: "regular" | "postponed" | "moved-in";
      groupId: string;
      groupName: string;
      coachName: string | null;
      startTime: string | null;
      endTime: string | null;
      sessionId: string | null;
      cancelled: boolean;
      cancelReason: string | null;
      /** Moved here from this day (moved-in) … */
      originalDate: Date | null;
      /** … or moved from here to this day/time (postponed). */
      movedTo: { date: Date; startTime: string | null; endTime: string | null } | null;
      /** Times differ from the weekly slot (same day). */
      retimed: boolean;
      saved: boolean;
      presentCount: number;
      totalCount: number;
    };
    const entries: Entry[] = [];

    for (const g of groups) {
      const slots = slotsOn(g.schedule, date);
      const s = ownBy.get(g.id);
      if (slots.length === 0 && !s) continue;
      const base = {
        groupId: g.id,
        groupName: g.name,
        coachName: g.coachName,
        sessionId: s?.id ?? null,
        cancelled: s?.cancelled ?? false,
        cancelReason: s?.cancelReason ?? null,
        originalDate: null,
        ...counts(s),
      };
      if (s?.movedToDate && ymd(s.movedToDate) !== ymd(date)) {
        entries.push({
          ...base,
          kind: "postponed",
          startTime: s.originalStart ?? slots[0]?.startTime ?? null,
          endTime: s.originalEnd ?? slots[0]?.endTime ?? null,
          movedTo: { date: s.movedToDate, startTime: s.startTime, endTime: s.endTime },
          retimed: false,
        });
      } else if (s?.startTime) {
        entries.push({
          ...base,
          kind: "regular",
          startTime: s.startTime,
          endTime: s.endTime,
          movedTo: null,
          retimed:
            s.startTime !== (s.originalStart ?? slots[0]?.startTime) ||
            s.endTime !== (s.originalEnd ?? slots[0]?.endTime),
        });
      } else if (slots.length > 0) {
        for (const slot of slots) {
          entries.push({
            ...base,
            kind: "regular",
            startTime: slot.startTime,
            endTime: slot.endTime,
            movedTo: null,
            retimed: false,
          });
        }
      } else {
        entries.push({ ...base, kind: "regular", startTime: null, endTime: null, movedTo: null, retimed: false });
      }
    }

    for (const s of movedIn) {
      const g = groupBy.get(s.groupId);
      if (!g) continue;
      entries.push({
        kind: "moved-in",
        groupId: g.id,
        groupName: g.name,
        coachName: g.coachName,
        startTime: s.startTime,
        endTime: s.endTime,
        sessionId: s.id,
        cancelled: s.cancelled,
        cancelReason: s.cancelReason,
        originalDate: s.date,
        movedTo: null,
        retimed: false,
        ...counts(s),
      });
    }

    entries.sort(
      (a, b) =>
        (a.startTime ?? "99:99").localeCompare(b.startTime ?? "99:99") ||
        a.groupName.localeCompare(b.groupName),
    );
    return serialize({ date, entries });
  }

  // ---------- Reschedule one session ----------

  /**
   * Sessions of `groupIds` happening on `date` (weekly slots not moved away or
   * cancelled, plus sessions moved onto that date), excluding one session.
   */
  private async occurrencesOn(
    groups: { id: string; name: string; coachName: string | null; schedule: unknown }[],
    date: Date,
    exclude: { sessionId?: string; groupId: string; originalDate: Date },
  ) {
    const ids = groups.map((g) => g.id);
    const [own, movedIn] = await Promise.all([
      this.prisma.attendanceSession.findMany({ where: { groupId: { in: ids }, date } }),
      this.prisma.attendanceSession.findMany({
        where: { groupId: { in: ids }, movedToDate: date, cancelled: false },
      }),
    ]);
    const ownBy = new Map(own.map((s) => [s.groupId, s]));
    const out: { groupId: string; groupName: string; coachName: string | null; startTime: string; endTime: string }[] = [];
    for (const g of groups) {
      const isSelf = g.id === exclude.groupId && ymd(date) === ymd(exclude.originalDate);
      if (isSelf) continue; // the session being moved
      const s = ownBy.get(g.id);
      if (s && (s.cancelled || (s.movedToDate && ymd(s.movedToDate) !== ymd(date)))) continue;
      if (s?.startTime && s.endTime) {
        out.push({ groupId: g.id, groupName: g.name, coachName: g.coachName, startTime: s.startTime, endTime: s.endTime });
      } else {
        for (const slot of slotsOn(g.schedule, date))
          out.push({ groupId: g.id, groupName: g.name, coachName: g.coachName, startTime: slot.startTime, endTime: slot.endTime });
      }
    }
    for (const s of movedIn) {
      if (s.id === exclude.sessionId || !s.startTime || !s.endTime) continue;
      const g = groups.find((x) => x.id === s.groupId)!;
      out.push({ groupId: g.id, groupName: g.name, coachName: g.coachName, startTime: s.startTime, endTime: s.endTime });
    }
    return out;
  }

  /**
   * What moving this session would do, before confirming: where it is now,
   * clashes on the new date (same group that day, or the same coach at
   * overlapping times), and what moves along (saved marks, guests, trials).
   */
  async reschedulePreview(dto: AttendanceRescheduleDto) {
    const group = await this.prisma.group.findUnique({
      where: { id: dto.groupId },
      select: { id: true, name: true, coachName: true, schedule: true },
    });
    if (!group) throw new NotFoundException("Group not found");
    if (dto.startTime >= dto.endTime) {
      throw new BadRequestException("The end time must be after the start time");
    }
    const original = toDateOnly(dto.date);
    const newDate = toDateOnly(dto.newDate);
    const existing = await this.prisma.attendanceSession.findUnique({
      where: { groupId_date: { groupId: group.id, date: original } },
      include: { records: { select: { isGuest: true } } },
    });
    const when = this.when(
      existing ?? { date: original, movedToDate: null, startTime: null, endTime: null, originalStart: null, originalEnd: null },
      group.schedule,
    );

    const coach = normCoach(group.coachName);
    const sameCoach = coach
      ? await this.prisma.group.findMany({
          where: { id: { not: group.id }, coachName: { not: null } },
          select: { id: true, name: true, coachName: true, schedule: true },
        }).then((gs) => gs.filter((g) => normCoach(g.coachName) === coach))
      : [];
    const occ = await this.occurrencesOn([group, ...sameCoach], newDate, {
      sessionId: existing?.id,
      groupId: group.id,
      originalDate: original,
    });
    const conflicts = occ
      .filter((o) =>
        o.groupId === group.id ? true : overlaps(dto.startTime, dto.endTime, o.startTime, o.endTime),
      )
      .map((o) => ({ type: o.groupId === group.id ? ("group" as const) : ("coach" as const), ...o, date: newDate }));

    const trialsCount = await this.prisma.trial.count({
      where: { groupId: group.id, trialDate: when.actualDate },
    });
    const recordCount = existing?.records.filter((r) => !r.isGuest).length ?? 0;
    const guestCount = existing?.records.filter((r) => r.isGuest).length ?? 0;
    return serialize({
      group: { id: group.id, name: group.name, coachName: group.coachName },
      current: {
        date: when.actualDate,
        startTime: when.startTime,
        endTime: when.endTime,
        originalDate: original,
        originalStart: when.originalStart,
        originalEnd: when.originalEnd,
      },
      proposed: { date: newDate, startTime: dto.startTime, endTime: dto.endTime },
      unchanged:
        ymd(newDate) === ymd(when.actualDate) &&
        dto.startTime === when.startTime &&
        dto.endTime === when.endTime,
      conflicts,
      /** Attendance already saved: it moves with the session. */
      hasRecords: recordCount > 0,
      recordCount,
      guestCount,
      trialsCount,
    });
  }

  /**
   * Moves this one session to another date/time. The weekly schedule is not
   * touched. Saved marks and guests stay on the session (so they move with
   * it); trials booked on its day move to the new day. Opening the original
   * day then shows "postponed to …" — no second checklist, no absences.
   */
  async reschedule(dto: AttendanceRescheduleDto) {
    const preview = await this.reschedulePreview(dto);
    const original = toDateOnly(dto.date);
    const newDate = toDateOnly(dto.newDate);
    const { id } = await this.createSession({ groupId: dto.groupId, date: dto.date, notes: undefined });
    const session = await this.prisma.attendanceSession.findUniqueOrThrow({
      where: { id },
      include: { group: { select: { schedule: true } } },
    });
    const slot = slotsOn(session.group.schedule, original)[0] ?? null;
    const origStart = session.originalStart ?? slot?.startTime ?? null;
    const origEnd = session.originalEnd ?? slot?.endTime ?? null;
    const prevDate = session.movedToDate ?? session.date;
    const sameDay = ymd(newDate) === ymd(original);
    const backToNormal = sameDay && dto.startTime === origStart && dto.endTime === origEnd;

    await this.prisma.attendanceSession.update({
      where: { id },
      data: backToNormal
        ? { movedToDate: null, startTime: null, endTime: null, originalStart: null, originalEnd: null, rescheduledAt: null }
        : {
            movedToDate: sameDay ? null : newDate,
            startTime: dto.startTime,
            endTime: dto.endTime,
            originalStart: origStart,
            originalEnd: origEnd,
            rescheduledAt: new Date(),
            // Moving a cancelled session means it's happening after all.
            cancelled: false,
            cancelReason: null,
          },
    });
    if (ymd(prevDate) !== ymd(newDate)) {
      await this.prisma.trial.updateMany({
        where: { groupId: dto.groupId, trialDate: prevDate },
        data: { trialDate: newDate },
      });
    }
    return serialize({
      session: await this.getSession(id),
      previous: preview.current,
      conflicts: preview.conflicts,
    });
  }

  /** Puts a rescheduled session back on its original day and times. */
  async clearReschedule(groupId: string, dateStr: string) {
    const date = toDateOnly(dateStr);
    const s = await this.prisma.attendanceSession.findUnique({
      where: { groupId_date: { groupId, date } },
      include: { group: { select: { schedule: true } } },
    });
    if (!s) throw new NotFoundException("Checklist not found");
    const slot = slotsOn(s.group.schedule, date)[0];
    const start = s.originalStart ?? slot?.startTime;
    const end = s.originalEnd ?? slot?.endTime;
    if (!start || !end) {
      throw new BadRequestException("This day has no regular time to go back to");
    }
    return this.reschedule({ groupId, date: dateStr, newDate: dateStr, startTime: start, endTime: end });
  }

  // ---------- Guest players (one session only) ----------

  /** Current players who could join this session as guests. */
  async guestCandidates(groupId: string, dateStr: string) {
    const date = toDateOnly(dateStr);
    const { year, month } = ymOf(date);
    const roster = await this.rosterStudents(groupId, year, month);
    const session = await this.prisma.attendanceSession.findUnique({
      where: { groupId_date: { groupId, date } },
      select: { records: { select: { studentId: true } } },
    });
    const taken = new Set([
      ...roster.map((s) => s.id),
      ...(session?.records.map((r) => r.studentId) ?? []),
    ]);
    const students = await this.prisma.student.findMany({
      where: { archived: false },
      orderBy: { fullName: "asc" },
      select: { id: true, fullName: true, phoneNumber: true, group: { select: { id: true, name: true } } },
    });
    return serialize(students.filter((s) => !taken.has(s.id)));
  }

  /**
   * Adds a player from another group to this one session. Their group,
   * monthly roster and fee don't change and no invoice is made — it's a
   * record on this session only (so it also moves if the session is moved).
   */
  async addGuest(dto: AttendanceGuestDto) {
    const student = await this.prisma.student.findUnique({
      where: { id: dto.studentId },
      select: { id: true, archived: true },
    });
    if (!student) throw new NotFoundException("Student not found");
    if (student.archived) throw new BadRequestException("This student has left the academy");

    const date = toDateOnly(dto.date);
    const { year, month } = ymOf(date);
    const roster = await this.rosterStudents(dto.groupId, year, month);
    if (roster.some((s) => s.id === dto.studentId)) {
      throw new ConflictException("Already on this group's list for this month");
    }
    const { id } = await this.createSession({ groupId: dto.groupId, date: dto.date, notes: undefined });
    const dup = await this.prisma.attendanceRecord.findUnique({
      where: { sessionId_studentId: { sessionId: id, studentId: dto.studentId } },
    });
    if (dup) throw new ConflictException("Already on this session");
    await this.prisma.attendanceRecord.create({
      data: { sessionId: id, studentId: dto.studentId, present: true, isGuest: true },
    });
    return this.getSession(id);
  }

  async removeGuest(sessionId: string, studentId: string) {
    const res = await this.prisma.attendanceRecord.deleteMany({
      where: { sessionId, studentId, isGuest: true },
    });
    if (res.count === 0) throw new NotFoundException("Guest not found on this session");
    return this.getSession(sessionId);
  }
}
