export function createBalanceRepository(prisma) {
  return {
    async findByMerchantId(merchantId) {
      return prisma.balance.findUnique({ where: { merchantId } });
    },

    /**
     * Kafenin bakiyesini `amount` kuruş artırır. Tek komut, atomik:
     *   UPDATE balances SET available = available + ? WHERE merchant_id = ?
     * Aynı anda iki mektup gelse bile artışlar birbirini ezmez (okuyup-yazmak yok).
     *
     * updateMany (cancel'daki gibi): satır yoksa hata FIRLATMAZ, count = 0 döner.
     * Döner: true → artırıldı, false → bu kafenin bakiye satırı yok
     */
    async credit(merchantId, amount, db = prisma) {
      const { count } = await db.balance.updateMany({
        where: { merchantId },
        data: { available: { increment: BigInt(amount) } }, // kolon BigInt, amount Number → çevir
      });
      return count > 0;
    },

    /**
     * Kafenin bakiyesini `amount` kuruş düşürür (iade). credit'in tersi, yine tek komut.
     * "Bakiye yetiyor mu?" kontrolü BİLEREK yok: müşteri parasını zaten geri aldı, bakiye
     * eksiye düşebilir (kafe parayı çekmiş olabilir). Eksi = kafenin bize borcu.
     */
    async debit(merchantId, amount, db = prisma) {
      const { count } = await db.balance.updateMany({
        where: { merchantId },
        data: { available: { decrement: BigInt(amount) } },
      });
      return count > 0;
    },
  };
}
