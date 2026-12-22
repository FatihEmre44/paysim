/**
 * REPOSITORY: settlements tablosuyla konuşan tek yer.
 *
 * Her ödeme bir satır: "bu kadar para, şu zamandan sonra available'a geçecek".
 */
export function createSettlementRepository(prisma) {
  return {
    /** Ödeme geldi → satırı yaz. Bakiye artışıyla AYNI transaction'da (db = tx). */
    async create({ paymentIntentId, merchantId, amount, availableAt }, db = prisma) {
      return db.settlement.create({
        data: { paymentIntentId, merchantId, amount: BigInt(amount), availableAt },
      });
    },

    /** İşçi için: vakti gelmiş (availableAt geçmiş) VE hâlâ pending olanlar, en eskiden başlayarak. */
    async findDue({ now, limit }) {
      return prisma.settlement.findMany({
        where: { status: 'pending', availableAt: { lte: now } },
        orderBy: { availableAt: 'asc' },
        take: limit,
      });
    },

    /**
     * Satırı "settled" yap — sadece hâlâ "pending" ise (koşullu update).
     * true → bu çağrı taşıdı, false → başka bir işçi önce taşımış.
     */
    async markSettled(paymentIntentId, db = prisma) {
      const result = await db.settlement.updateMany({
        where: { paymentIntentId, status: 'pending' },
        data: { status: 'settled', settledAt: new Date() },
      });
      return result.count > 0;
    },
  };
}
