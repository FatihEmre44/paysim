-- CreateEnum
CREATE TYPE "payment_attempt_status" AS ENUM ('pending', 'succeeded', 'failed');

-- AlterTable
ALTER TABLE "payment_intents" ADD COLUMN     "last_payment_error_code" TEXT;

-- CreateTable
CREATE TABLE "payment_attempts" (
    "id" TEXT NOT NULL,
    "payment_intent_id" TEXT NOT NULL,
    "status" "payment_attempt_status" NOT NULL DEFAULT 'pending',
    "card_brand" TEXT NOT NULL,
    "card_last4" TEXT NOT NULL,
    "decline_code" TEXT,
    "bank_authorization_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payment_attempts_payment_intent_id_idx" ON "payment_attempts"("payment_intent_id");

-- AddForeignKey
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_payment_intent_id_fkey" FOREIGN KEY ("payment_intent_id") REFERENCES "payment_intents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
