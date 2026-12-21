-- CreateEnum
CREATE TYPE "capture_method" AS ENUM ('automatic', 'manual');

-- CreateEnum
CREATE TYPE "bank_action" AS ENUM ('capture', 'void');

-- AlterEnum
ALTER TYPE "payment_intent_status" ADD VALUE 'requires_capture';

-- AlterTable
ALTER TABLE "payment_intents" ADD COLUMN     "capture_before" TIMESTAMPTZ(3),
ADD COLUMN     "capture_method" "capture_method" NOT NULL DEFAULT 'automatic',
ADD COLUMN     "pending_bank_action" "bank_action";

-- CreateIndex
CREATE INDEX "payment_intents_status_capture_before_idx" ON "payment_intents"("status", "capture_before");

-- CreateIndex
CREATE INDEX "payment_intents_pending_bank_action_idx" ON "payment_intents"("pending_bank_action");
