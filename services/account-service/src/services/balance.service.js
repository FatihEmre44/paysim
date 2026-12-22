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

// Ödemenin parası bu kadar süre sonra kullanılabilir olur (T+1: tam 24 saat)
export const SETTLEMENT_DELAY_MS = 24 * 60 * 60 * 1000;

export function createBalanceService({
  balanceRepository,
  processedMessageRepository,
  settlementRepository,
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
     * Kafka'dan PaymentSucceeded mektubu geldi → para PENDING'e girer + settlement satırı yazılır.
     * 24 saat sonra settlement işçisi available'a taşır.
     *   payload: { paymentIntentId, merchantId, amount, currency }
     *
     * Süre, mektubun işlendiği andan değil ödemenin olduğu andan (occurredAt) sayılır:
     * Kafka 2 saat kapalı kalsa bile para ödemeden 24 saat sonra serbest kalır.
     */
    async applyPaymentSucceeded(event) {
      const { paymentIntentId, merchantId, amount } = event.payload;

      return applyOnce(event, async (tx) => {
        const credited = await balanceRepository.creditPending(merchantId, amount, tx);
        if (!credited) return false; // kafe yok

        await settlementRepository.create(
          {
            paymentIntentId,
            merchantId,
            amount,
            availableAt: new Date(new Date(event.occurredAt).getTime() + SETTLEMENT_DELAY_MS),
          },
          tx,
        );
        return true;
      });
    },

    /**
     * Kafka'dan PaymentRefunded mektubu geldi → kafenin bakiyesini düşür (eksiye düşebilir).
     *   payload: { refundId, paymentIntentId, merchantId, amount, currency }
     *   amount = iade edilen tutar (kısmi iadede ödemenin tamamı değil)
     */
    async applyPaymentRefunded(event) {
      const { merchantId, amount } = event.payload;
      // İade AVAILABLE'dan düşer (para yoldayken bile; eksiye inebilir, settlement'ta kapanır)
      return applyOnce(event, (tx) => balanceRepository.debit(merchantId, amount, tx));
    },

    /**
     * SETTLEMENT: tek bir satırın parasını pending'den available'a taşı.
     *   settlement = { paymentIntentId, merchantId, amount, ... }  (settlementRepository.findDue'dan)
     *
     * İki iş TEK pakette (arada çökerse ya para kaybolur ya iki kez taşınır):
     *   1. satırı "settled" yap — başka bir işçi önce yaptıysa DUR, hiçbir şey taşıma
     *   2. bakiyede pending → available (kafenin satırı yoksa throw → paket geri alınır,
     *      satır pending kalır, sonraki turda tekrar denenir)
     *
     * Döner: true → bu çağrı taşıdı, false → başka bir işçi önce taşımış
     */
    async settle(settlement) {
      const { paymentIntentId, merchantId, amount } = settlement;
      return await transaction(async (tx) => {
        const marked = await settlementRepository.markSettled(paymentIntentId, tx);
        if (!marked) return false; // başkası benden önce taşıdı

        const moved = await balanceRepository.movePendingToAvailable(merchantId, amount, tx);
        if (!moved) throw new MerchantNotFoundError(merchantId); // kafe yok → paket geri alınır
        return true;
      });
    },
  };

  /**
   * Mektubu BİR kez uygula: inbox kaydı + bakiye değişikliği tek pakette.
   * changeBalance(tx): bakiyeyi değiştiren iş → true / false (false = kafenin bakiye satırı yok)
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
        const changed = await changeBalance(tx);

        // 3. kafe yoksa throw → paket geri alınır, 1'deki inbox kaydı da silinir.
        //    Böylece mektup bozuk mektup kutusundan sonra tekrar işlenebilir.
        if (!changed) throw new MerchantNotFoundError(event.payload.merchantId);
      });
      return 'applied';
    } catch (err) {
      // Paketin DIŞINDA: neden başarısız olduğunu ayıkla
      // mektup tekrar gelmiş (inbox) ya da aynı ödeme için 2. mektup (settlements satırı zaten var)
      if (isUniqueViolation(err)) return 'duplicate';
      if (err instanceof MerchantNotFoundError) return 'merchant_not_found';
      throw err; // beklenmeyen hata (veritabanı kapalı vs.) → consumer 5 sn sonra tekrar dener
    }
  }
}
