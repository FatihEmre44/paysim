-- AlterTable
ALTER TABLE "authorizations" ADD COLUMN     "reference" TEXT NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "authorizations_reference_key" ON "authorizations"("reference");

-- ============================================================================
-- ELLE EKLENDİ (Prisma şemada CHECK kuralı yazamıyor)
--
-- Güvenlik ağı: kart limiti ASLA eksiye düşemez.
-- Kodda "yetiyorsa düşür" kontrolü zaten var; bu kural, kodda bir hata yapsak
-- bile veritabanının eksi limiti kabul etmemesini sağlar.
-- NULL (limitsiz kart) bu kurala takılmaz: Postgres'te NULL >= 0 "bilinmiyor" sayılır,
-- CHECK de sadece kesin "yanlış" olanı reddeder.
-- ============================================================================
ALTER TABLE "cards"
  ADD CONSTRAINT "cards_available_limit_non_negative" CHECK ("available_limit" >= 0);
