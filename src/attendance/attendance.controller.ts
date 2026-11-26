import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import { AttendanceService } from "./attendance.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { MonthPipe, OptionalDatePipe, YearPipe } from "../common/pipes";
import {
  attendanceGuestSchema,
  attendanceRescheduleSchema,
  type AttendanceGuestDto,
  type AttendanceRescheduleDto,
  attendanceCancelSchema,
  type AttendanceCancelDto,
  attendanceDaySaveSchema,
  type AttendanceDaySaveDto,
  attendanceSaveSchema,
  attendanceSessionSchema,
  type AttendanceSaveDto,
  type AttendanceSessionDto,
} from "../common/schemas";

@Controller("attendance")
@UseGuards(JwtAuthGuard)
export class AttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  @Get("overview")
  overview(
    @Query("year", YearPipe) year: number,
    @Query("month", MonthPipe) month: number,
  ) {
    return this.attendance.overview(year, month);
  }

  @Get("group/:groupId")
  monthGrid(
    @Param("groupId", ParseUUIDPipe) groupId: string,
    @Query("year", YearPipe) year: number,
    @Query("month", MonthPipe) month: number,
  ) {
    return this.attendance.monthGrid(groupId, year, month);
  }

  @Get("student/:studentId")
  studentMonth(
    @Param("studentId", ParseUUIDPipe) studentId: string,
    @Query("year", YearPipe) year: number,
    @Query("month", MonthPipe) month: number,
  ) {
    return this.attendance.studentMonth(studentId, year, month);
  }

  /**
   * The checklist for one group on one day WITHOUT creating it: `id` is null
   * until it's first saved. Lets the "Today" screen show a checklist without
   * leaving empty sessions behind just because someone looked.
   */
  @Get("day")
  day(
    @Query("groupId", ParseUUIDPipe) groupId: string,
    @Query("date", new OptionalDatePipe("date")) date?: string,
  ) {
    if (!date) throw new BadRequestException("date is required");
    return this.attendance.day(groupId, date);
  }

  /** Save the checklist for a group + day, creating the session if needed. */
  @Put("day")
  saveDay(@Body(new ZodValidationPipe(attendanceDaySaveSchema)) body: AttendanceDaySaveDto) {
    return this.attendance.saveDay(body);
  }

  /** Sessions happening on a date, in time order (incl. moved/postponed). */
  @Get("agenda")
  agenda(@Query("date", new OptionalDatePipe("date")) date?: string) {
    if (!date) throw new BadRequestException("date is required");
    return this.attendance.agenda(date);
  }

  /** Check a reschedule before confirming (current time, clashes, what moves). */
  @Post("reschedule/preview")
  reschedulePreview(@Body(new ZodValidationPipe(attendanceRescheduleSchema)) body: AttendanceRescheduleDto) {
    return this.attendance.reschedulePreview(body);
  }

  /** Move this one session (the weekly schedule stays as it is). */
  @Put("reschedule")
  reschedule(@Body(new ZodValidationPipe(attendanceRescheduleSchema)) body: AttendanceRescheduleDto) {
    return this.attendance.reschedule(body);
  }

  /** Put a rescheduled session back on its original day/times. */
  @Put("reschedule/clear")
  clearReschedule(@Body(new ZodValidationPipe(attendanceCancelSchema)) body: AttendanceCancelDto) {
    return this.attendance.clearReschedule(body.groupId, body.date);
  }

  /** Players who could join a session as guests. */
  @Get("guests/candidates")
  guestCandidates(
    @Query("groupId", ParseUUIDPipe) groupId: string,
    @Query("date", new OptionalDatePipe("date")) date?: string,
  ) {
    if (!date) throw new BadRequestException("date is required");
    return this.attendance.guestCandidates(groupId, date);
  }

  @Post("guests")
  addGuest(@Body(new ZodValidationPipe(attendanceGuestSchema)) body: AttendanceGuestDto) {
    return this.attendance.addGuest(body);
  }

  @Delete("session/:id/guests/:studentId")
  removeGuest(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("studentId", ParseUUIDPipe) studentId: string,
  ) {
    return this.attendance.removeGuest(id, studentId);
  }

  /** Cancel a group's session on a day (rain, holiday…). */
  @Put("day/cancel")
  cancelDay(@Body(new ZodValidationPipe(attendanceCancelSchema)) body: AttendanceCancelDto) {
    return this.attendance.cancelDay(body);
  }

  @Put("day/uncancel")
  uncancelDay(@Body(new ZodValidationPipe(attendanceCancelSchema)) body: AttendanceCancelDto) {
    return this.attendance.uncancelDay(body.groupId, body.date);
  }

  @Get("session/:id")
  getSession(@Param("id", ParseUUIDPipe) id: string) {
    return this.attendance.getSession(id);
  }

  @Post("session")
  createSession(
    @Body(new ZodValidationPipe(attendanceSessionSchema)) body: AttendanceSessionDto,
  ) {
    return this.attendance.createSession(body);
  }

  @Put("session/:id")
  saveSession(
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(attendanceSaveSchema)) body: AttendanceSaveDto,
  ) {
    return this.attendance.saveSession(id, body);
  }

  @Delete("session/:id")
  deleteSession(@Param("id", ParseUUIDPipe) id: string) {
    return this.attendance.deleteSession(id);
  }
}
