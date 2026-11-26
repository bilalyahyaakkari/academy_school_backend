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
} from "@nestjs/common";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { OptionalDatePipe } from "../common/pipes";
import {
  trialConvertSchema,
  trialSchema,
  trialStatusSchema,
  type TrialConvertDto,
  type TrialDto,
  type TrialStatusDto,
} from "../common/schemas";
import { TrialsService } from "./trials.service";

@Controller("trials")
@UseGuards(JwtAuthGuard)
export class TrialsController {
  constructor(private readonly trials: TrialsService) {}

  /** GET /trials?status=SCHEDULED,ATTENDED&from=&to= */
  @Get()
  list(
    @Query("status") status?: string,
    @Query("from", new OptionalDatePipe("from")) from?: string,
    @Query("to", new OptionalDatePipe("to")) to?: string,
  ) {
    return this.trials.list({ status, from, to });
  }

  @Get(":id")
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.trials.findOne(id);
  }

  @Post()
  create(@Body(new ZodValidationPipe(trialSchema)) body: TrialDto) {
    return this.trials.create(body);
  }

  @Put(":id")
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(trialSchema)) body: TrialDto,
  ) {
    return this.trials.update(id, body);
  }

  @Patch(":id/status")
  setStatus(
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(trialStatusSchema)) body: TrialStatusDto,
  ) {
    return this.trials.setStatus(id, body.status);
  }

  /** Turn the trial into a real student. */
  @Post(":id/convert")
  convert(
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(trialConvertSchema)) body: TrialConvertDto,
  ) {
    return this.trials.convert(id, body);
  }

  @Delete(":id")
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.trials.remove(id);
  }
}
