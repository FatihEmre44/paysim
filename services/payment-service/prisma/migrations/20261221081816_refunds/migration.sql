-- CreateEnum
CREATE TYPE "refund_status" AS ENUM ('pending', 'succeeded', 'failed');

-- AlterTable
ALTER TABLE "payment_intents" ADD COLUMN     "amount_refunded" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "refunds" (
    "id" TEXT NOT NULL,
    "payment_intent_id" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "status" "refund_status" NOT NULL DEFAULT 'pending',
    "failure_code" TEXT,
    "bank_refund_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "refunds_payment_intent_id_idx" ON "refunds"("payment_intent_id");

-- CreateIndex
CREATE INDEX "refunds_status_created_at_idx" ON "refunds"("status", "created_at");

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_intent_id_fkey" FOREIGN KEY ("payment_intent_id") REFERENCES "payment_intents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ============================================================================
-- ELLE EKLENDİ (Prisma şemada CHECK kuralı yazamıyor)
--
-- Güvenlik ağı: iade toplamı eksi olamaz ve ödeme tutarını ASLA geçemez.
-- Kodda koşullu UPDATE zaten var; bu kural kodda hata yapsak bile parayı korur.
-- ============================================================================
ALTER TABLE "payment_intents"
  ADD CONSTRAINT "payment_intents_amount_refunded_range"
  CHECK ("amount_refunded" >= 0 AND "amount_refunded" <= "amount");
