import { Module } from "@nestjs/common";
import { StudentsModule } from "../students/students.module";
import { TrialsService } from "./trials.service";
import { TrialsController } from "./trials.controller";

@Module({
  imports: [StudentsModule],
  providers: [TrialsService],
  controllers: [TrialsController],
})
export class TrialsModule {}
