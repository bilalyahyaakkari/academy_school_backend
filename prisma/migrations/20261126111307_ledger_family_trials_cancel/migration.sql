-- CreateEnum
CREATE TYPE "SiblingDiscountType" AS ENUM ('NONE', 'PERCENT', 'FIXED');

-- CreateEnum
CREATE TYPE "TransactionKind" AS ENUM ('FEE', 'UNIFORM');

-- CreateEnum
CREATE TYPE "TrialStatus" AS ENUM ('SCHEDULED', 'ATTENDED', 'NO_SHOW', 'JOINED', 'DECLINED');

-- AlterTable
ALTER TABLE "AttendanceSession" ADD COLUMN     "cancelReason" TEXT,
ADD COLUMN     "cancelled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "discount" DECIMAL(10,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Settings" ADD COLUMN     "siblingDiscountType" "SiblingDiscountType" NOT NULL DEFAULT 'NONE',
ADD COLUMN     "siblingDiscountValue" DECIMAL(10,2) NOT NULL DEFAULT 0,
ADD COLUMN     "whatsappReceiptTemplate" TEXT;

-- AlterTable
ALTER TABLE "Student" ADD COLUMN     "familyId" TEXT;

-- CreateTable
CREATE TABLE "Transaction" (
    "id" TEXT NOT NULL,
    "kind" "TransactionKind" NOT NULL,
    "studentId" TEXT NOT NULL,
    "paymentId" TEXT,
    "uniformId" TEXT,
    "amount" DECIMAL(10,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL DEFAULT 'CASH',
    "date" DATE NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Transaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Trial" (
    "id" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "phoneNumber" TEXT,
    "dateOfBirth" DATE,
    "groupId" TEXT,
    "trialDate" DATE NOT NULL,
    "status" "TrialStatus" NOT NULL DEFAULT 'SCHEDULED',
    "notes" TEXT,
    "studentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Trial_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Transaction_date_idx" ON "Transaction"("date");

-- CreateIndex
CREATE INDEX "Transaction_studentId_idx" ON "Transaction"("studentId");

-- CreateIndex
CREATE INDEX "Transaction_paymentId_idx" ON "Transaction"("paymentId");

-- CreateIndex
CREATE INDEX "Transaction_uniformId_idx" ON "Transaction"("uniformId");

-- CreateIndex
CREATE INDEX "Trial_trialDate_idx" ON "Trial"("trialDate");

-- CreateIndex
CREATE INDEX "Trial_status_idx" ON "Trial"("status");

-- CreateIndex
CREATE INDEX "Student_familyId_idx" ON "Student"("familyId");

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_uniformId_fkey" FOREIGN KEY ("uniformId") REFERENCES "Uniform"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trial" ADD CONSTRAINT "Trial_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trial" ADD CONSTRAINT "Trial_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Backfill the money ledger from what's already recorded, so reports and
-- receipts start from the real history. Each invoice / uniform with money on
-- it becomes one transaction for its current paid total, dated on its last
-- payment date (or the day it was last updated when no date was kept).
-- ---------------------------------------------------------------------------
INSERT INTO "Transaction" ("id", "kind", "studentId", "paymentId", "amount", "method", "date", "note", "createdAt")
SELECT gen_random_uuid()::text, 'FEE', p."studentId", p."id", p."paidAmount",
       COALESCE(p."paymentMethod", 'CASH'),
       COALESCE(p."paymentDate", p."updatedAt"::date),
       -- Stamp it with the invoice's own last-update time (written by Prisma
       -- in UTC), not now(): imported history must sort before anything new.
       'Imported from existing records', p."updatedAt"
FROM "Payment" p
WHERE p."paidAmount" > 0;

INSERT INTO "Transaction" ("id", "kind", "studentId", "uniformId", "amount", "method", "date", "note", "createdAt")
SELECT gen_random_uuid()::text, 'UNIFORM', u."studentId", u."id", u."paidAmount",
       'CASH',
       COALESCE(u."paidAt", u."updatedAt"::date),
       'Imported from existing records', u."updatedAt"
FROM "Uniform" u
WHERE u."paidAmount" > 0;
