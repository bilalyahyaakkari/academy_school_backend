import { Module } from "@nestjs/common";
import { SupplierOrdersService } from "./supplier-orders.service";
import { SupplierOrdersController } from "./supplier-orders.controller";

@Module({
  providers: [SupplierOrdersService],
  controllers: [SupplierOrdersController],
})
export class SupplierOrdersModule {}
