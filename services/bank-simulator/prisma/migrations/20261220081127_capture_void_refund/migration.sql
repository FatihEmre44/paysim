-- CreateEnum
CREATE TYPE "hold_status" AS ENUM ('held', 'captured', 'released');

-- AlterTable
ALTER TABLE "authorizations" ADD COLUMN     "amount_refunded" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "hold_status" "hold_status";

-- CreateTable
CREATE TABLE "refunds" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "authorization_id" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "approved" BOOLEAN NOT NULL,
    "decline_code" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "refunds_reference_key" ON "refunds"("reference");

-- CreateIndex
CREATE INDEX "refunds_authorization_id_idx" ON "refunds"("authorization_id");

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_authorization_id_fkey" FOREIGN KEY ("authorization_id") REFERENCES "authorizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ============================================================================
-- ELLE EKLENDİ
--
-- 1) Eski onaylı çekimler: o zamanlar "bloke" diye bir şey yoktu, onay = para çekildi.
--    O yüzden hepsini captured sayıyoruz (iade edilebilsinler).
-- ============================================================================
UPDATE "authorizations" SET "hold_status" = 'captured' WHERE "approved" = true;

-- 2) Güvenlik ağı: iade toplamı eksi olamaz ve çekilen tutarı ASLA geçemez.
--    Kodda koşullu UPDATE zaten var; bu kural kodda hata yapsak bile veritabanını korur.
ALTER TABLE "authorizations"
  ADD CONSTRAINT "authorizations_amount_refunded_range"
  CHECK ("amount_refunded" >= 0 AND "amount_refunded" <= "amount");
