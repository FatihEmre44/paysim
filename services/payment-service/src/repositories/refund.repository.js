/**
 * REPOSITORY: refunds tablosuyla (ve iade payı için payment_intents.amount_refunded ile) konuşan yer.
 */
export function createRefundRepository(prisma) {
  // Bankaya gönderirken lazım olanlar: ödemenin kendisi + onaylanan denemenin ID'si (reference)
  const withApprovedAttempt = {
    paymentIntent: { include: { attempts: { where: { status: 'succeeded' } } } },
  };

  return {
    /**
     * Payı ayır: "ödeme succeeded VE toplam aşılmıyorsa amount_refunded'ı artır" — TEK komut.
     * İki iade aynı anda gelirse ikincisi, birincinin ayırdığı payı görür.
     * Prisma iki sütunu karşılaştıramadığı için düz SQL (bankadaki refundIfCaptured gibi).
     * Döner: true → ayrıldı, false → koşul tutmadı
     */
    async reserve({ paymentIntentId, merchantId, amount }, db) {
      const count = await db.$executeRaw`
        UPDATE payment_intents
        SET amount_refunded = amount_refunded + ${amount}, updated_at = now()
        WHERE id = ${paymentIntentId}
          AND merchant_id = ${merchantId}
          AND status = 'succeeded'
          AND amount_refunded + ${amount} <= amount`;
      return count === 1;
    },

    async create(refund, db) {
      return db.refund.create({ data: refund });
    },

    /** Sadece bu kafenin iadesi (başkasınınki → null, hiç yokmuş gibi) */
    async findForMerchant(id, merchantId) {
      return prisma.refund.findFirst({ where: { id, paymentIntent: { merchantId } } });
    },

    async findToSend(id) {
      return prisma.refund.findUnique({ where: { id }, include: withApprovedAttempt });
    },

    /**
     * Bankaya gönderilmeyi bekleyen iadeler. Capture'ı bankaya henüz İLETİLMEMİŞ ödemelerinkiler
     * hariç: banka o parayı hâlâ "bloke" sanır ve iadeyi kalıcı olarak reddeder.
     */
    async findPending({ limit }) {
      return prisma.refund.findMany({
        where: { status: 'pending', paymentIntent: { pendingBankAction: null } },
        include: withApprovedAttempt,
        orderBy: { createdAt: 'asc' },
        take: limit,
      });
    },

    /**
     * Bankanın cevabını yaz — SADECE iade hâlâ "pending" ise (koşullu UPDATE).
     * Aynı iadeyi iki işçi birden sonuçlandırırsa biri null alır → ikinci mektup yazılmaz,
     * pay iki kez geri bırakılmaz. Transaction içinden (tx) çağrılır.
     */
    async finish({ id, approved, failureCode, bankRefundId }, db) {
      const { count } = await db.refund.updateMany({
        where: { id, status: 'pending' },
        data: {
          status: approved ? 'succeeded' : 'failed',
          failureCode: approved ? null : failureCode,
          bankRefundId,
        },
      });
      if (count === 0) return null;

      return db.refund.findUnique({ where: { id }, include: { paymentIntent: true } });
    },

    /** Telafi: banka kesin reddetti → ayrılan payı geri bırak. */
    async release({ paymentIntentId, amount }, db) {
      await db.paymentIntent.update({
        where: { id: paymentIntentId },
        data: { amountRefunded: { decrement: amount } },
      });
    },
  };
}
