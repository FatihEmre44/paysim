import { AppError } from '@paymentsim/http';

export function createBalanceService({ balanceRepository }) {
  return {
    async getBalance(merchantId) {
      const balance = await balanceRepository.findByMerchantId(merchantId);

      if (!balance) {
        throw new AppError(404, 'balance_not_found', 'Bakiye bulunamadı');
      }

      // Veritabanında BigInt (5000n) olarak duruyor. JSON.stringify BigInt'i desteklemez,
      // bu yüzden Number'a çeviriyoruz. Number 9 katrilyon kuruşa kadar hatasız tutar —
      // bir kafenin bakiyesi için fazlasıyla yeterli.
      return {
        available: Number(balance.available),
        pending: Number(balance.pending),
        currency: 'TRY',
      };
    },
  };
}
