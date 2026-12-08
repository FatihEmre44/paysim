import { z } from 'zod';
import { createEvent, envelopeSchema } from './envelope.js';

// ---------------------------------------------------------------------------
// PaymentSucceeded (v1)
// Yayınlayan: payment-service
// Dinleyen:   account-service (merchant bakiyesini artırır)
// ---------------------------------------------------------------------------

export const paymentSucceededPayloadSchema = z.object({
  paymentIntentId: z.string().min(1),
  merchantId: z.string().min(1),
  /** Kuruş cinsinden, pozitif tam sayı. 5000 = 50,00 TL */
  amount: z.number().int().positive(),
  currency: z.literal('TRY'),
});

export const paymentSucceededSchema = envelopeSchema(
  'PaymentSucceeded',
  1,
  paymentSucceededPayloadSchema,
);

export type PaymentSucceededPayload = z.infer<typeof paymentSucceededPayloadSchema>;
export type PaymentSucceeded = z.infer<typeof paymentSucceededSchema>;

export const createPaymentSucceeded = (payload: PaymentSucceededPayload): PaymentSucceeded =>
  createEvent('PaymentSucceeded', 1, payload);

// ---------------------------------------------------------------------------
// payment.events topic'ine düşebilecek bütün event'ler.
// Yeni bir event eklendiğinde buraya da eklenir.
// `type` alanına göre doğru şemayı seçer (discriminated union).
// ---------------------------------------------------------------------------

export const paymentEventSchema = z.discriminatedUnion('type', [paymentSucceededSchema]);

export type PaymentEvent = z.infer<typeof paymentEventSchema>;
