import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
  UsePipes,
} from "@nestjs/common";
import { StudentsService } from "./students.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  studentSchema,
  importStudentsSchema,
  bulkDeleteSchema,
  changeGroupSchema,
  linkSiblingSchema,
  linkFamilySchema,
  type LinkFamilyDto,
  type ChangeGroupDto,
  type LinkSiblingDto,
  type StudentDto,
  type ImportStudentsDto,
  type BulkDeleteDto,
} from "../common/schemas";

@Controller("students")
@UseGuards(JwtAuthGuard)
export class StudentsController {
  constructor(private readonly students: StudentsService) {}

  @Get()
  list(
    @Query("q") q?: string,
    @Query("groupId") groupId?: string,
    @Query("archived") archived?: "exclude" | "only" | "include",
  ) {
    return this.students.list({ q, groupId, archived });
  }

  /** Families page: existing families, same-phone suggestions, all students. */
  @Get("families")
  families() {
    return this.students.familiesOverview();
  }

  /** Link several students as one family. */
  @Post("families")
  linkFamily(@Body(new ZodValidationPipe(linkFamilySchema)) body: LinkFamilyDto) {
    return this.students.linkFamily(body.studentIds);
  }

  @Get(":id")
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.students.findOne(id);
  }

  @Post()
  @UsePipes(new ZodValidationPipe(studentSchema))
  create(@Body() body: StudentDto) {
    return this.students.create(body);
  }

  @Post("import")
  importMany(
    @Body(new ZodValidationPipe(importStudentsSchema)) body: ImportStudentsDto,
  ) {
    return this.students.importMany(body);
  }

  @Post("bulk-delete")
  bulkDelete(
    @Body(new ZodValidationPipe(bulkDeleteSchema)) body: BulkDeleteDto,
  ) {
    return this.students.bulkDelete(body);
  }

  @Put(":id")
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(studentSchema)) body: StudentDto,
  ) {
    return this.students.update(id, body);
  }

  @Get(":id/sibling-suggestions")
  siblingSuggestions(@Param("id", ParseUUIDPipe) id: string) {
    return this.students.siblingSuggestions(id);
  }

  @Post(":id/siblings")
  linkSibling(
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(linkSiblingSchema)) body: LinkSiblingDto,
  ) {
    return this.students.linkSibling(id, body.siblingId);
  }

  @Delete(":id/family")
  unlinkSibling(@Param("id", ParseUUIDPipe) id: string) {
    return this.students.unlinkSibling(id);
  }

  /** Move a student to another group (or none) — the "Change group" action. */
  @Patch(":id/group")
  changeGroup(
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(changeGroupSchema)) body: ChangeGroupDto,
  ) {
    return this.students.changeGroup(id, body.groupId);
  }

  @Patch(":id/archive")
  archive(@Param("id", ParseUUIDPipe) id: string) {
    return this.students.setArchived(id, true);
  }

  @Patch(":id/unarchive")
  unarchive(@Param("id", ParseUUIDPipe) id: string) {
    return this.students.setArchived(id, false);
  }

  @Delete(":id")
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.students.remove(id);
  }
}
