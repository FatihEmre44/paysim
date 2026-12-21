import { z } from 'zod';
import { createEvent } from './envelope.js';

// ---------------------------------------------------------------------------
// PaymentSucceeded (v1)
// Yayınlayan: payment-service
// Dinleyen:   account-service (merchant bakiyesini artırır)
// ---------------------------------------------------------------------------

export const paymentSucceededSchema = z.object({
  eventId: z.uuid(),
  type: z.literal('PaymentSucceeded'),
  version: z.literal(1),
  occurredAt: z.iso.datetime(),
  payload: z.object({
    paymentIntentId: z.string().min(1),
    merchantId: z.string().min(1),
    amount: z.number().int().positive(), // kuruş cinsinden: 5000 = 50,00 TL
    currency: z.literal('TRY'),
  }),
});

/**
 * Örnek kullanım (payment-service'te):
 *   const event = createPaymentSucceeded({ paymentIntentId, merchantId, amount, currency: 'TRY' });
 */
export function createPaymentSucceeded(payload) {
  return createEvent('PaymentSucceeded', 1, payload);
}

// ---------------------------------------------------------------------------
// PaymentRefunded (v1)
// Yayınlayan: payment-service (banka iadeyi yaptıktan sonra)
// Dinleyen:   account-service (merchant bakiyesini düşürür; eksiye düşebilir)
// ---------------------------------------------------------------------------

export const paymentRefundedSchema = z.object({
  eventId: z.uuid(),
  type: z.literal('PaymentRefunded'),
  version: z.literal(1),
  occurredAt: z.iso.datetime(),
  payload: z.object({
    refundId: z.string().min(1),
    paymentIntentId: z.string().min(1),
    merchantId: z.string().min(1),
    amount: z.number().int().positive(), // İADE edilen tutar (kuruş), ödemenin tamamı değil
    currency: z.literal('TRY'),
  }),
});

export function createPaymentRefunded(payload) {
  return createEvent('PaymentRefunded', 1, payload);
}

// ---------------------------------------------------------------------------
// payment.events topic'ine düşebilecek bütün event'ler.
// Yeni bir event eklendiğinde listeye de eklenir.
// Zod, gelen mesajın `type` alanına bakıp doğru şemayı seçer.
//
// Örnek kullanım (account-service'te, Kafka'dan mesaj gelince):
//   const result = paymentEventSchema.safeParse(JSON.parse(message.value));
//   if (!result.success) { ...bozuk mesaj... }
// ---------------------------------------------------------------------------

export const paymentEventSchema = z.discriminatedUnion('type', [
  paymentSucceededSchema,
  paymentRefundedSchema,
]);
