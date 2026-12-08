/**
 * API key'lerle ilgili veritabanı işlemleri.
 */
export function createApiKeyRepository(prisma) {
  return {
    /**
     * Hash'e göre key'i bulur. Bulamazsa null döner.
     * key_hash kolonu unique olduğu için findUnique kullanabiliyoruz (index sayesinde çok hızlı).
     */
    async findByHash(keyHash) {
      return prisma.apiKey.findUnique({
        where: { keyHash },
        select: { id: true, merchantId: true, revokedAt: true },
      });
    },
  };
}
