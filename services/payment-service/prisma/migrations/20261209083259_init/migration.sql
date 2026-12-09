-- CreateEnum
CREATE TYPE "payment_intent_status" AS ENUM ('requires_payment_method', 'processing', 'succeeded', 'canceled');

-- CreateTable
CREATE TABLE "payment_intents" (
    "id" TEXT NOT NULL,
    "merchant_id" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'TRY',
    "description" TEXT,
    "status" "payment_intent_status" NOT NULL DEFAULT 'requires_payment_method',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_intents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payment_intents_merchant_id_idx" ON "payment_intents"("merchant_id");
