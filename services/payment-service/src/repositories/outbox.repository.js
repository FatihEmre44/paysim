/**
 * REPOSITORY: outbox_events tablosuyla konuşan tek yer.
 *
 * Mektup HER ZAMAN iş verisiyle aynı transaction'da yazılmalı → `db` parametresine tx verilir.
 */
export function createOutboxRepository(prisma) {
  return {
    /**
     * Bir event'i (mektubu) outbox'a ekler.
     *
     *   topic: hangi kutu ("payment.events")
     *   key:   Kafka mesaj key'i (paymentIntentId)
     *   event: createPaymentSucceeded(...) ile oluşturulmuş zarf → { eventId, type, ... }
     */
    async add({ topic, key, event }, db = prisma) {
      // db.outboxEvent → modelin adı (OutboxEvent), tablonun adı (outbox_events) değil
      return db.outboxEvent.create({
        data: {
          id: event.eventId,
          topic,
          key,
          payload: event, // zarfın tamamı
          // createdAt otomatik doluyor; publishedAt null kalıyor → "henüz gönderilmedi"
        },
      });
    },
  };
}
