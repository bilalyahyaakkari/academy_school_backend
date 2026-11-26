import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ScheduleModule } from "@nestjs/schedule";
import { PrismaModule } from "./prisma/prisma.module";
import { AuthModule } from "./auth/auth.module";
import { StudentsModule } from "./students/students.module";
import { GroupsModule } from "./groups/groups.module";
import { PaymentsModule } from "./payments/payments.module";
import { RosterModule } from "./roster/roster.module";
import { AttendanceModule } from "./attendance/attendance.module";
import { SettingsModule } from "./settings/settings.module";
import { UniformsModule } from "./uniforms/uniforms.module";
import { HealthModule } from "./health/health.module";
import { BillingModule } from "./billing/billing.module";
import { ReportsModule } from "./reports/reports.module";
import { TrialsModule } from "./trials/trials.module";
import { SupplierOrdersModule } from "./supplier-orders/supplier-orders.module";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    PrismaModule,
    BillingModule,
    AuthModule,
    StudentsModule,
    GroupsModule,
    PaymentsModule,
    RosterModule,
    AttendanceModule,
    SettingsModule,
    UniformsModule,
    HealthModule,
    ReportsModule,
    TrialsModule,
    SupplierOrdersModule,
  ],
})
export class AppModule {}
