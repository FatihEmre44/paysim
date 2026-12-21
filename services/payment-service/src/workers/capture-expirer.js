/**
 * CAPTURE-EXPIRER: 5 gün içinde capture edilmeyen blokeleri iptal eder.
 *
 * Kafe unutursa müşterinin parası sonsuza kadar kilitli kalmasın → otomatik void.
 * Kimse istek atmadığı için bunu bir endpoint yapamaz → arka planda bakan bir işçi.
 *
 *   her 20 dakikada:
 *     requires_capture VE captureBefore geçmiş ödemeleri bul
 *     her biri için: koşullu UPDATE → canceled + bankaya "void" işareti
 *     (bankaya göndermeyi bank-sync yapar; banka kapalıysa bile işaret kaybolmaz)
 *
 * Yarış: kafe TAM o anda capture ederse koşullu UPDATE'lerden sadece biri kazanır.
 */
import { createPeriodicTask } from '../lib/periodic-task.js';

const BATCH_SIZE = 50;

export function createCaptureExpirer({
  paymentIntentRepository,
  logger,
  intervalMs = 20 * 60_000, // 5 günlük süre için birkaç dakikalık gecikme önemsiz
}) {
  /** Tek tur. Kaç ödemeyi iptal ettiğini döner. */
  async function expireOnce(now = new Date()) {
    let expired = 0;

    // 50'şer 50'şer, bitene kadar (bir turda 50'den fazla süresi dolan olabilir)
    for (;;) {
      const batch = await paymentIntentRepository.findExpiredHolds({ now, limit: BATCH_SIZE });

      for (const paymentIntent of batch) {
        const canceled = await paymentIntentRepository.expireHold(paymentIntent.id, now);
        if (!canceled) continue; // kafe bizden önce capture etti

        expired++;
        logger.info(
          { paymentIntentId: paymentIntent.id, merchantId: paymentIntent.merchantId },
          'bloke süresi doldu, ödeme otomatik iptal edildi',
        );
      }

      if (batch.length < BATCH_SIZE) return expired;
    }
  }

  const task = createPeriodicTask({ run: () => expireOnce(), intervalMs, logger });

  return { expireOnce, start: task.start, stop: task.stop };
}
