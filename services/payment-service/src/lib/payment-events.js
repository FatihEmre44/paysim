import { createPaymentRefunded, createPaymentSucceeded, Topics } from '@paymentsim/events';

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

/**
 * account-service'e "iade yapıldı, bakiyeden düş" mektubunu yazar.
 * İadeyi "succeeded" yapan transaction'ın içinden (tx ile) çağrılır.
 *
 * key = paymentIntentId: aynı ödemenin "başarılı" ve "iade" mektupları sırayla gider.
 */
export async function addPaymentRefundedEvent(outboxRepository, refund, tx) {
  const event = createPaymentRefunded({
    refundId: refund.id,
    paymentIntentId: refund.paymentIntentId,
    merchantId: refund.paymentIntent.merchantId,
    amount: Number(refund.amount),
    currency: refund.paymentIntent.currency,
  });

  await outboxRepository.add(
    { topic: Topics.PAYMENT_EVENTS, key: refund.paymentIntentId, event },
    tx,
  );
}
