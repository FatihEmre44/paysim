/**
 * REPOSITORY: payment_intents tablosuyla konuşan tek yer.
 *
 * `db = prisma` parametresi: normalde fonksiyon prisma ile çalışır. Ama bir transaction'ın
 * İÇİNDEN çağrılırsa transaction nesnesini (tx) alır — böylece sorgu o transaction'a dahil olur.
 *   create(data)       → kendi başına
 *   create(data, tx)   → transaction'ın parçası (geri alınırsa bu da geri alınır)
 */
export function createPaymentIntentRepository(prisma) {
  return {
    async create(paymentIntent, db = prisma) {
      return db.paymentIntent.create({ data: paymentIntent });
    },

    /**
     * Ödemeyi ID'siyle bulur — ama SADECE bu kafeye aitse.
     *
     * İki koşul birlikte aranıyor: id VE merchantId.
     * Başka kafenin ödemesi istenirse sonuç, hiç olmayan bir ödemeyle AYNI: null.
     * Böylece "bu ödeme var ama senin değil" bilgisi hiçbir yerde ortaya çıkmıyor.
     */
    async findForMerchant(id, merchantId) {
      return prisma.paymentIntent.findFirst({ where: { id, merchantId } });
    },
  };
}
