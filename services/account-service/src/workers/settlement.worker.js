/**
 * SETTLEMENT İŞÇİSİ: ödemeden 24 saat geçmiş paraları pending'den available'a taşır.
 *
 * Kimse istek atmıyor, saati kollayan biri lazım (capture-expirer gibi):
 *
 *   her 3 dakikada:
 *     vakti gelmiş VE hâlâ pending satırları bul (50'şer 50'şer, bitene kadar)
 *     her biri için balanceService.settle → TEK transaction: satır "settled" + bakiye taşıma
 *
 * İki kopya aynı satırı aynı anda taşımaya kalkarsa settle'daki koşullu UPDATE sadece birini geçirir.
 */
import { createPeriodicTask } from '../lib/periodic-task.js';

const BATCH_SIZE = 50;

export function createSettlementWorker({
  settlementRepository,
  balanceService,
  logger,
  intervalMs = 3 * 60_000,
}) {
  /** Tek tur. Kaç satırı taşıdığını döner. */
  async function settleOnce(now = new Date()) {
    let settled = 0;

    for (;;) {
      const due = await settlementRepository.findDue({ now, limit: BATCH_SIZE });

      for (const settlement of due) {
        const moved = await balanceService.settle(settlement);
        if (!moved) continue; // başka bir kopya bizden önce taşıdı

        settled++;
        logger.info(
          {
            paymentIntentId: settlement.paymentIntentId,
            merchantId: settlement.merchantId,
            amount: Number(settlement.amount),
          },
          'para kullanılabilir oldu (pending → available)',
        );
      }

      if (due.length < BATCH_SIZE) return settled;
    }
  }

  const task = createPeriodicTask({ run: () => settleOnce(), intervalMs, logger });

  return { settleOnce, start: task.start, stop: task.stop };
}
