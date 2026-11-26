import { Global, Module } from "@nestjs/common";
import { LedgerService } from "./ledger.service";
import { FeeService } from "./fee.service";

/** Money building blocks shared by payments, uniforms, students, groups, settings. */
@Global()
@Module({
  providers: [LedgerService, FeeService],
  exports: [LedgerService, FeeService],
})
export class BillingModule {}
