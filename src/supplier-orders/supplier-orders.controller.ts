import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  supplierOrderCreateSchema,
  supplierOrderPreviewSchema,
  supplierReceiptSchema,
  type SupplierOrderCreateDto,
  type SupplierOrderPreviewDto,
  type SupplierReceiptDto,
} from "../common/schemas";
import { SupplierOrdersService } from "./supplier-orders.service";

@Controller("supplier-orders")
@UseGuards(JwtAuthGuard)
export class SupplierOrdersController {
  constructor(private readonly orders: SupplierOrdersService) {}

  @Get()
  list() {
    return this.orders.list();
  }

  /** Quantities per size for chosen requests (+ which are already ordered). */
  @Post("preview")
  preview(@Body(new ZodValidationPipe(supplierOrderPreviewSchema)) body: SupplierOrderPreviewDto) {
    return this.orders.preview(body.uniformIds);
  }

  @Post()
  create(@Body(new ZodValidationPipe(supplierOrderCreateSchema)) body: SupplierOrderCreateDto) {
    return this.orders.create(body);
  }

  @Get(":id")
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.orders.findOne(id);
  }

  @Post(":id/ordered")
  markOrdered(@Param("id", ParseUUIDPipe) id: string) {
    return this.orders.markOrdered(id);
  }

  @Post(":id/draft")
  markDraft(@Param("id", ParseUUIDPipe) id: string) {
    return this.orders.markDraft(id);
  }

  @Delete(":id")
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.orders.remove(id);
  }

  /** Record a delivery batch from the supplier. */
  @Post(":id/receipts")
  receive(
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(supplierReceiptSchema)) body: SupplierReceiptDto,
  ) {
    return this.orders.receive(id, body);
  }

  @Delete(":id/receipts/:receiptId")
  removeReceipt(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("receiptId", ParseUUIDPipe) receiptId: string,
  ) {
    return this.orders.removeReceipt(id, receiptId);
  }
}
