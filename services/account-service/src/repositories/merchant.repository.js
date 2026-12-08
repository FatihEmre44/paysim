/**
 * REPOSITORY katmanı: veritabanıyla konuşan TEK yer.
 *
 * Kural: Prisma'yı sadece repository'ler kullanır. Service katmanı
 * "veritabanı" kelimesini bilmez; sadece repository'nin fonksiyonlarını çağırır.
 * Yarın Prisma'yı başka bir araçla değiştirsek sadece bu dosyalar değişir.
 */
export function createMerchantRepository(prisma) {
  return {
    /**
     * Merchant'ı, ilk API key'ini ve 0 TL'lik bakiyesini TEK SEFERDE oluşturur.
     *
     * Prisma iç içe (nested) create'leri tek bir transaction'da çalıştırır:
     * üçü birden kaydedilir ya da hiçbiri kaydedilmez. Yarım kayıt olmaz
     * (örn. merchant var ama bakiyesi yok gibi bir durum oluşamaz).
     */
    async createWithApiKey({ merchant, apiKey }) {
      return prisma.merchant.create({
        data: {
          id: merchant.id,
          name: merchant.name,
          email: merchant.email,
          apiKeys: {
            create: { id: apiKey.id, keyHash: apiKey.keyHash, last4: apiKey.last4 },
          },
          balance: {
            create: {}, // available: 0, pending: 0 (şemadaki varsayılanlar)
          },
        },
      });
    },
  };
}
