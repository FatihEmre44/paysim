/**
 * REPOSITORY: payment_intents tablosuyla konuşan tek yer.
 */
export function createPaymentIntentRepository(prisma) {
  return {
    async create(paymentIntent) {
      return prisma.paymentIntent.create({ data: paymentIntent });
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
