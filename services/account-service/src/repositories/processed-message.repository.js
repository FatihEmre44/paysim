/**
 * REPOSITORY: processed_messages (inbox) tablosuyla konuşan tek yer.
 *
 * Bakiye artırmayla AYNI transaction'da yazılmalı → `db` parametresine tx verilir.
 */
export function createProcessedMessageRepository(prisma) {
  return {
    /**
     * "Bu mektubu işledim" kaydı.
     * Aynı eventId daha önce yazıldıysa Prisma P2002 fırlatır (id = primary key, unique)
     * → mektup TEKRAR gelmiş demektir.
     */
    async add({ eventId, type }, db = prisma) {
      return db.processedMessage.create({ data: { id: eventId, type } });
    },
  };
}
