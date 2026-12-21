/**
 * BANK-SYNC: bizim veritabanımızda verilen capture/void kararlarını bankaya iletir.
 *
 * Neden önce bizim veritabanı, sonra banka? Capture ile cancel aynı anda gelirse kazananı
 * bizim koşullu UPDATE'imiz seçer (tek komut, tek kazanan). Bankaya sadece kazananın işi gider,
 * yani bankaya hiçbir zaman aynı ödeme için hem capture hem void gitmez.
 *
 * Karar verilince ödemeye işaret konur (pendingBankAction = 'capture' | 'void'):
 *   1. İstek anında hemen denenir (syncNow) → banka açıksa iş orada biter.
 *   2. Banka kapalıysa işaret kalır; bu işçi her 30 saniyede işaretlileri bulup tekrar dener.
 *
 * Tekrar göndermek güvenli: banka aynı capture/void'i iki kez yapmaz, aynı cevabı verir.
 */
import { BankResultUnknownError, BankUnavailableError } from '../clients/bank-client.js';
import { createPeriodicTask } from '../lib/periodic-task.js';

const BATCH_SIZE = 50;

export function createBankSync({
  paymentIntentRepository,
  bankClient,
  logger,
  intervalMs = 30_000,
}) {
  // Tek ödemenin bekleyen işini bankaya gönderir. Banka hatasını yukarı fırlatır.
  async function send(paymentIntent) {
    const action = paymentIntent.pendingBankAction;
    if (!action) return; // bu arada başkası iletmiş

    // Bankaya giden reference = onaylanan denemenin ID'si (att_...)
    const [approvedAttempt] = paymentIntent.attempts;
    await bankClient[action](approvedAttempt.id);

    await paymentIntentRepository.clearBankAction(paymentIntent.id, action);
    logger.info({ paymentIntentId: paymentIntent.id, action }, `bankaya iletildi: ${action}`);
  }

  /** Tek tur: işaretli ödemeleri bankaya ilet. Kaç tane ilettiğini döner. */
  async function syncOnce() {
    const pending = await paymentIntentRepository.findPendingBankActions({ limit: BATCH_SIZE });

    let sent = 0;
    for (const paymentIntent of pending) {
      try {
        await send(paymentIntent);
        sent++;
      } catch (err) {
        if (err instanceof BankUnavailableError || err instanceof BankResultUnknownError) {
          // Banka cevap vermiyor; kalanları da sorup her birinde 5 sn beklemeyelim
          logger.warn({ err: err.message }, 'bank-sync: banka cevap vermedi, sonraki turda');
          break;
        }
        // Banka isteği reddetti (4xx) — bu bir hata, ama diğer ödemeleri bekletmesin
        logger.error(
          { paymentIntentId: paymentIntent.id, err: err.message },
          'bank-sync: banka işi kabul etmedi',
        );
      }
    }
    return sent;
  }

  /**
   * İstek anında hemen dene. Hata FIRLATMAZ: başarısız olursa işaret kalır, işçi sonra dener.
   * (Kafeye cevap, bankaya iletilip iletilmemesine bağlı değil — karar zaten verildi.)
   */
  async function syncNow(paymentIntentId) {
    try {
      const paymentIntent = await paymentIntentRepository.findWithApprovedAttempt(paymentIntentId);
      await send(paymentIntent);
    } catch (err) {
      logger.warn(
        { paymentIntentId, err: err.message },
        'bankaya hemen iletilemedi, bank-sync tekrar deneyecek',
      );
    }
  }

  const task = createPeriodicTask({ run: syncOnce, intervalMs, logger });

  return { syncOnce, syncNow, start: task.start, stop: task.stop };
}
