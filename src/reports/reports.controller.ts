import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { OptionalDatePipe } from "../common/pipes";
import { ReportsService } from "./reports.service";

@Controller("reports")
@UseGuards(JwtAuthGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /** GET /reports/daily?date=YYYY-MM-DD (default today) or ?from=&to= */
  @Get("daily")
  daily(
    @Query("date", new OptionalDatePipe("date")) date?: string,
    @Query("from", new OptionalDatePipe("from")) from?: string,
    @Query("to", new OptionalDatePipe("to")) to?: string,
  ) {
    return this.reports.daily({ date, from, to });
  }
}
