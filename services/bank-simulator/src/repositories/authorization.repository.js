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
    async approveIfFunds(authorization, card) {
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
          data: { ...authorization, approved: true },
        });
      });
    },
  };
}
