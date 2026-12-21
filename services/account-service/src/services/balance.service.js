import { AppError } from '@paymentsim/http';
import { Prisma } from '../../generated/prisma/index.js';

// Kafka tarafında HTTP yok → AppError (404 vs.) yerine kendi küçük hata sınıfımız
class MerchantNotFoundError extends Error {
  constructor(merchantId) {
    super(`merchant bulunamadı: ${merchantId}`);
    this.name = 'MerchantNotFoundError';
  }
}

// P2002 = unique kuralı ihlal edildi (merchant.service.js'teki kontrolün aynısı)
function isUniqueViolation(err) {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

export function createBalanceService({
  balanceRepository,
  processedMessageRepository,
  transaction,
}) {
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

    /**
     * Kafka'dan PaymentSucceeded mektubu geldi → kafenin bakiyesini artır.
     *   payload: { paymentIntentId, merchantId, amount, currency }
     */
    async applyPaymentSucceeded(event) {
      return applyOnce(event, balanceRepository.credit);
    },

    /**
     * Kafka'dan PaymentRefunded mektubu geldi → kafenin bakiyesini düşür (eksiye düşebilir).
     *   payload: { refundId, paymentIntentId, merchantId, amount, currency }
     *   amount = iade edilen tutar (kısmi iadede ödemenin tamamı değil)
     */
    async applyPaymentRefunded(event) {
      return applyOnce(event, balanceRepository.debit);
    },
  };

  /**
   * Mektubu BİR kez uygula: inbox kaydı + bakiye değişikliği tek pakette.
   * changeBalance: credit (artır) ya da debit (düşür) → (merchantId, amount, tx) => true / false
   *
   * Döner (consumer buna göre davranır):
   *   'applied'            → bakiye değişti
   *   'duplicate'          → bu mektup daha önce işlenmiş, hiçbir şey yapılmadı
   *   'merchant_not_found' → kafenin bakiye satırı yok → consumer bozuk mektup kutusuna atar
   */
  async function applyOnce(event, changeBalance) {
    try {
      // TEK paket: inbox kaydı + bakiye değişikliği ya birlikte olur ya hiç olmaz
      await transaction(async (tx) => {
        // 1. mektubu işlenmiş olarak kaydet (aynı eventId daha önce yazıldıysa → P2002)
        await processedMessageRepository.add({ eventId: event.eventId, type: event.type }, tx);

        // 2. bakiyeyi değiştir (false → kafenin bakiye satırı yok)
        const changed = await changeBalance(event.payload.merchantId, event.payload.amount, tx);

        // 3. kafe yoksa throw → paket geri alınır, 1'deki inbox kaydı da silinir.
        //    Böylece mektup bozuk mektup kutusundan sonra tekrar işlenebilir.
        if (!changed) throw new MerchantNotFoundError(event.payload.merchantId);
      });
      return 'applied';
    } catch (err) {
      // Paketin DIŞINDA: neden başarısız olduğunu ayıkla
      if (isUniqueViolation(err)) return 'duplicate'; // mektup tekrar gelmiş
      if (err instanceof MerchantNotFoundError) return 'merchant_not_found';
      throw err; // beklenmeyen hata (veritabanı kapalı vs.) → consumer 5 sn sonra tekrar dener
    }
  }
}
