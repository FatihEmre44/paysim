export function createBalanceRepository(prisma) {
  return {
    async findByMerchantId(merchantId) {
      return prisma.balance.findUnique({ where: { merchantId } });
    },
  };
}
