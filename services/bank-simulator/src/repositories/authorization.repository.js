/**
 * REPOSITORY: authorizations tablosuyla (ve limit düşürürken cards ile) konuşan yer.
 */
export function createAuthorizationRepository(prisma) {
  return {
    async findByReference(reference) {
      return prisma.authorization.findUnique({ where: { reference } }); // yoksa null
    },

    async saveDeclined(authorization, declineCode) {
      return prisma.authorization.create({
        data: { ...authorization, approved: false, declineCode },
      });
    },

    /**
     * Limit yetiyorsa düşürür VE onay kaydını yazar. Limit yetmiyorsa null döner.
     *
     * İkisi TEK transaction içinde: ya ikisi birden olur ya hiçbiri.
     * Örneğin limit düştükten sonra kayıt yazılamazsa (aynı reference'la başka bir
     * istek bizden önce yazdıysa) limit düşürme de geri alınır. Para kaybolmaz.
     */
    async approveIfFunds(authorization, card, holdStatus) {
      // $transaction(async (tx) => ...): içeride prisma yerine tx kullanılır.
      // Fonksiyon hata fırlatırsa Postgres içerideki her şeyi geri alır (ROLLBACK).
      return prisma.$transaction(async (tx) => {
        // Limitsiz kartta (null) düşürülecek bir şey yok
        if (card.availableLimit !== null) {
          // "Limit en az `amount` ise `amount` kadar düşür" — TEK komut.
          // Kontrol ve düşürme aynı SQL cümlesinde olduğu için iki istek arasına
          // kimse giremez (race condition yok). Oluşan SQL:
          //   UPDATE cards SET available_limit = available_limit - $amount
          //   WHERE id = $id AND available_limit >= $amount
          const { count } = await tx.card.updateMany({
            where: { id: card.id, availableLimit: { gte: authorization.amount } },
            data: { availableLimit: { decrement: authorization.amount } },
          });

          // 0 satır değişti = limit yetmedi. Hiçbir şey değişmediği için geri alınacak bir şey de yok.
          if (count === 0) return null;
        }

        return tx.authorization.create({
          data: { ...authorization, approved: true, holdStatus },
        });
      });
    },

    /**
     * Bloke → çekildi. "Sadece hâlâ bloke ise" — koşullu UPDATE (aynı anda void gelirse
     * ikisinden sadece biri satırı değiştirir). Değiştirdiyse true döner.
     *   UPDATE authorizations SET hold_status = 'captured' WHERE id = $id AND hold_status = 'held'
     */
    async capture(authorizationId) {
      const { count } = await prisma.authorization.updateMany({
        where: { id: authorizationId, holdStatus: 'held' },
        data: { holdStatus: 'captured' },
      });
      return count === 1;
    },

    /**
     * Bloke → serbest (void) VE kart limitini geri aç. İkisi TEK transaction'da:
     * blokeyi kaldırıp limiti açmadan çökersek müşterinin parası kilitli kalırdı.
     */
    async release(authorization) {
      return prisma.$transaction(async (tx) => {
        const { count } = await tx.authorization.updateMany({
          where: { id: authorization.id, holdStatus: 'held' },
          data: { holdStatus: 'released' },
        });
        if (count === 0) return false; // biri bizden önce capture/void yapmış

        await giveBackLimit(tx, authorization.cardId, authorization.amount);
        return true;
      });
    },

    async findRefundByReference(reference) {
      return prisma.refund.findUnique({ where: { reference } }); // yoksa null
    },

    async saveDeclinedRefund(refund, declineCode) {
      return prisma.refund.create({ data: { ...refund, approved: false, declineCode } });
    },

    /**
     * İadeyi yapar: iade toplamını artır + kart limitini geri aç + iade kaydını yaz.
     * Çekim captured değilse ya da iade toplamı çekilen tutarı aşacaksa null döner.
     *
     * Koşul iki SÜTUNU karşılaştırıyor (amount_refunded + X <= amount). Prisma'nın
     * updateMany'si sütunu sütunla karşılaştıramadığı için düz SQL yazıyoruz.
     * Yine TEK komut: kontrol ve artırma arasına başka bir iade giremez.
     */
    async refundIfCaptured(refund, authorization) {
      return prisma.$transaction(async (tx) => {
        const count = await tx.$executeRaw`
          UPDATE authorizations
          SET amount_refunded = amount_refunded + ${refund.amount}
          WHERE id = ${authorization.id}
            AND hold_status = 'captured'
            AND amount_refunded + ${refund.amount} <= amount`;
        if (count === 0) return null;

        await giveBackLimit(tx, authorization.cardId, refund.amount);

        return tx.refund.create({ data: { ...refund, approved: true } });
      });
    },
  };
}

/** Para karta geri döndü → limiti o kadar artır. Limitsiz kartta (null) dokunacak bir şey yok. */
async function giveBackLimit(tx, cardId, amount) {
  await tx.card.updateMany({
    where: { id: cardId, availableLimit: { not: null } },
    data: { availableLimit: { increment: amount } },
  });
}
