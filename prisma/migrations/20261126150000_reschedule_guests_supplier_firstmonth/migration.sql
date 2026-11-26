-- CreateEnum
CREATE TYPE "SupplierOrderStatus" AS ENUM ('DRAFT', 'ORDERED');

-- AlterTable
ALTER TABLE "AttendanceRecord" ADD COLUMN     "isGuest" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "AttendanceSession" ADD COLUMN     "endTime" TEXT,
ADD COLUMN     "movedToDate" DATE,
ADD COLUMN     "originalEnd" TEXT,
ADD COLUMN     "originalStart" TEXT,
ADD COLUMN     "rescheduledAt" TIMESTAMP(3),
ADD COLUMN     "startTime" TEXT;

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "locked" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "pricingNote" TEXT;

-- AlterTable
ALTER TABLE "Student" ADD COLUMN     "trainingStartDate" DATE;

-- AlterTable
ALTER TABLE "Uniform" ADD COLUMN     "supplierOrderId" TEXT;

-- CreateTable
CREATE TABLE "SupplierOrder" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "status" "SupplierOrderStatus" NOT NULL DEFAULT 'DRAFT',
    "notes" TEXT,
    "orderedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupplierOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierOrderLine" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "size" VARCHAR(20) NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "SupplierOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierReceipt" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "receivedAt" DATE NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplierReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierReceiptLine" (
    "id" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "size" VARCHAR(20) NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "SupplierReceiptLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SupplierOrder_number_key" ON "SupplierOrder"("number");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierOrderLine_orderId_size_key" ON "SupplierOrderLine"("orderId", "size");

-- CreateIndex
CREATE INDEX "SupplierReceipt_orderId_idx" ON "SupplierReceipt"("orderId");

-- CreateIndex
CREATE INDEX "AttendanceSession_movedToDate_idx" ON "AttendanceSession"("movedToDate");

-- CreateIndex
CREATE INDEX "Uniform_supplierOrderId_idx" ON "Uniform"("supplierOrderId");

-- AddForeignKey
ALTER TABLE "Uniform" ADD CONSTRAINT "Uniform_supplierOrderId_fkey" FOREIGN KEY ("supplierOrderId") REFERENCES "SupplierOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierOrderLine" ADD CONSTRAINT "SupplierOrderLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SupplierOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierReceipt" ADD CONSTRAINT "SupplierReceipt_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SupplierOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierReceiptLine" ADD CONSTRAINT "SupplierReceiptLine_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "SupplierReceipt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

