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

    /**
     * Relay için: henüz gönderilmemiş mektuplar, en eskiden başlayarak en fazla `limit` tane.
     *   SELECT * FROM outbox_events WHERE published_at IS NULL ORDER BY created_at LIMIT ?
     * (@@index([publishedAt, createdAt]) tam bu sorgu için)
     */
    async findUnpublished(limit) {
      return prisma.outboxEvent.findMany({
        where: { publishedAt: null },
        orderBy: { createdAt: 'asc' },
        take: limit,
      });
    },

    /**
     * Relay için: Kafka "aldım" dedikten sonra mektuplara "gönderildi" damgası vurur.
     */
    async markPublished(ids) {
      await prisma.outboxEvent.updateMany({
        where: { id: { in: ids } },
        data: { publishedAt: new Date() },
      });
    },
  };
}
