/**
 * RECONCILIATION (mutabakat): takılı ödemeleri bankaya sorup düzelten işçi.
 *
 * Bir ödeme neden takılır? Confirm sırasında bankanın cevabı kaybolursa (zaman aşımı, bağlantı
 * koptu) para çekilmiş de olabilir, çekilmemiş de. Ödemeyi bilerek "processing"te bırakıyoruz.
 * Bu işçi onları bulur ve doğruyu bankadan öğrenir — son sözü banka söyler.
 *
 *   her 20 saniyede:
 *     1. takılı denemeleri bul: "pending" VE 40 saniyeden eski
 *        (yenilere dokunmuyoruz: cevapları birazdan gelebilir; erken sorarsak banka
 *         "görmedim" deyip reference'ı kapatır ve sağlam bir ödeme sebepsiz reddedilir)
 *     2. her biri için bankaya sor: "bu reference'a ne oldu?"
 *     3. cevaba göre, TEK transaction'da:
 *          onaylandı  → deneme + ödeme "succeeded" + outbox'a "ödeme başarılı" mektubu
 *          reddedildi → deneme "failed", ödeme "requires_payment_method" (kafe tekrar deneyebilir)
 *          cevap yok  → hiçbir şey yapma; deneme "pending" kaldığı için sonraki turda yine bulunur
 *
 * Yarış: payment-service'ten 2 kopya aynı denemeyi aynı anda düzeltmeye çalışırsa
 * "sadece hâlâ pending ise güncelle" kuralı (finishPendingAttempt) yalnızca birini geçirir.
 *
 * Relay'den AYRI bir parça: banka çökerse mektuplar yine gider, Kafka çökerse ödemeler yine düzelir.
 */
import { addPaymentSucceededEvent } from '../lib/payment-events.js';

const BATCH_SIZE = 50;

export function createReconciler({
  paymentIntentRepository,
  outboxRepository,
  transaction,
  bankClient,
  logger,
  intervalMs = 20_000, // ne sıklıkla uyanır
  stuckAfterMs = 40_000, // bir deneme kaç ms sonra "takılı" sayılır (banka: 5 sn × 2 deneme + pay)
}) {
  let running = false;
  let timer = null;
  let currentRound = null;

  // Bankanın cevabını yazar. Başkası bizden önce düzelttiyse hiçbir şey yazmaz.
  async function settle(attempt, result) {
    return transaction(async (tx) => {
      const updated = await paymentIntentRepository.finishPendingAttempt(
        {
          paymentIntentId: attempt.paymentIntentId,
          attemptId: attempt.id,
          approved: result.approved,
          declineCode: result.declineCode,
          bankAuthorizationId: result.authorizationId,
        },
        tx,
      );
      if (!updated) return null;

      if (result.approved) {
        await addPaymentSucceededEvent(outboxRepository, updated, tx);
      }
      return updated;
    });
  }

  /**
   * Tek tur. Kaç ödemeyi düzelttiğini döner.
   * (Testler bunu doğrudan çağırır — 20 saniye beklemesinler diye.)
   */
  async function reconcileOnce() {
    const stuck = await paymentIntentRepository.findStuckAttempts({
      olderThan: new Date(Date.now() - stuckAfterMs),
      limit: BATCH_SIZE,
    });

    let settled = 0;
    for (const attempt of stuck) {
      let result;
      try {
        result = await bankClient.resolve({
          reference: attempt.id,
          last4: attempt.cardLast4,
          amount: Number(attempt.paymentIntent.amount),
        });
      } catch (err) {
        // Banka cevap vermiyor. Kalanları da sormayalım (her biri 5 sn zaman aşımı bekler);
        // hepsi "pending" kaldı, sonraki turda yine bulunacaklar.
        logger.warn(
          { attemptId: attempt.id, err: err.message },
          'reconciliation: banka cevap vermedi, sonraki turda tekrar denenecek',
        );
        break;
      }

      const updated = await settle(attempt, result);
      if (!updated) continue; // başka bir kopya bizden önce düzeltti

      settled++;
      logger.info(
        {
          paymentIntentId: updated.id,
          attemptId: attempt.id,
          approved: result.approved,
          declineCode: result.declineCode,
        },
        result.approved
          ? 'reconciliation: ödeme bankada onaylanmış → succeeded'
          : 'reconciliation: ödeme bankada reddedilmiş → tekrar denenebilir',
      );
    }
    return settled;
  }

  async function round() {
    try {
      await reconcileOnce();
    } catch (err) {
      // Veritabanı kapalı vb. Hiçbir şey kaybolmadı, sonraki turda tekrar.
      logger.error({ err: err.message }, 'reconciliation hatası, tekrar denenecek');
    }
    // setInterval değil: bir tur uzun sürerse sonraki onun üstüne binmesin (relay'deki gibi)
    if (running) timer = setTimeout(startRound, intervalMs);
  }

  function startRound() {
    currentRound = round();
  }

  return {
    reconcileOnce,

    start() {
      running = true;
      startRound();
    },

    // Graceful shutdown: yeni tur başlatma, çalışan turun bitmesini bekle
    async stop() {
      running = false;
      clearTimeout(timer);
      await currentRound;
    },
  };
}
