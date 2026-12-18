import { createPaymentSucceeded, Topics } from '@paymentsim/events';

/**
 * account-service'e "ödeme başarılı" mektubunu outbox'a yazar.
 * Hem confirm hem reconciliation kullanır.
 *
 * HER ZAMAN ödemeyi "succeeded" yapan transaction'ın içinden (tx ile) çağrılır:
 * ödeme ve mektup ya birlikte yazılır ya hiç yazılmaz.
 *
 * Sadece sözleşmedeki 4 alan (packages/events) — description gibi kafeye özel bilgiler
 * başka servise gitmez.
 */
export async function addPaymentSucceededEvent(outboxRepository, paymentIntent, tx) {
  const event = createPaymentSucceeded({
    paymentIntentId: paymentIntent.id,
    merchantId: paymentIntent.merchantId,
    amount: Number(paymentIntent.amount), // BigInt JSON'a yazılamaz
    currency: paymentIntent.currency,
  });

  await outboxRepository.add({ topic: Topics.PAYMENT_EVENTS, key: paymentIntent.id, event }, tx);
}
