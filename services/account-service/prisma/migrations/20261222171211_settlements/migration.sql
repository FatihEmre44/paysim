-- CreateEnum
CREATE TYPE "settlement_status" AS ENUM ('pending', 'settled');

-- CreateTable
CREATE TABLE "settlements" (
    "payment_intent_id" TEXT NOT NULL,
    "merchant_id" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "available_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "settlement_status" NOT NULL DEFAULT 'pending',
    "settled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlements_pkey" PRIMARY KEY ("payment_intent_id")
);

-- CreateIndex
CREATE INDEX "settlements_status_available_at_idx" ON "settlements"("status", "available_at");

-- CreateIndex
CREATE INDEX "settlements_merchant_id_idx" ON "settlements"("merchant_id");

-- AddForeignKey
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
