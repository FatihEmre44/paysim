/**
 * REFUND-SENDER: "pending" iadeleri bankaya gönderir ve cevabı yazar.
 *
 *   banka "yapıldı" dedi    → TEK transaction: iade "succeeded" + outbox'a PaymentRefunded mektubu
 *   banka KESİN reddetti    → TEK transaction: iade "failed" + ayrılan pay geri bırakılır (telafi)
 *   banka cevap vermedi     → hiçbir şey yapma; "pending" kaldı, 30 saniye sonra tekrar
 *
 * bank-sync gibi: istek anında hemen denenir (sendNow), olmazsa işçi tekrar dener.
 * Tekrar göndermek güvenli: banka aynı refundId'yi iki kez iade etmez, ilk cevabı verir.
 */
import { BankResultUnknownError, BankUnavailableError } from '../clients/bank-client.js';
import { addPaymentRefundedEvent } from '../lib/payment-events.js';
import { createPeriodicTask } from '../lib/periodic-task.js';

const BATCH_SIZE = 50;

export function createRefundSender({
  refundRepository,
  outboxRepository,
  transaction,
  bankClient,
  logger,
  intervalMs = 30_000,
}) {
  async function settle(refund, result) {
    return transaction(async (tx) => {
      const updated = await refundRepository.finish(
        {
          id: refund.id,
          approved: result.approved,
          failureCode: result.declineCode,
          bankRefundId: result.bankRefundId,
        },
        tx,
      );
      if (!updated) return null; // başkası bizden önce sonuçlandırdı

      if (result.approved) {
        await addPaymentRefundedEvent(outboxRepository, updated, tx);
      } else {
        await refundRepository.release(updated, tx);
      }
      return updated;
    });
  }

  // Tek iadeyi gönderir. Banka hatasını yukarı fırlatır.
  async function send(refund) {
    const [approvedAttempt] = refund.paymentIntent.attempts;
    const result = await bankClient.refund({
      reference: approvedAttempt.id, // hangi çekim
      refundId: refund.id, // hangi iade
      amount: Number(refund.amount),
    });

    const updated = await settle(refund, result);
    if (updated) {
      logger.info(
        { refundId: refund.id, status: updated.status, failureCode: updated.failureCode },
        result.approved ? 'iade yapıldı' : 'banka iadeyi reddetti, ayrılan pay geri bırakıldı',
      );
    }
  }

  /** Tek tur. Bankadan cevabı alınan iade sayısını döner. */
  async function sendOnce() {
    const pending = await refundRepository.findPending({ limit: BATCH_SIZE });

    let sent = 0;
    for (const refund of pending) {
      try {
        await send(refund);
        sent++;
      } catch (err) {
        if (err instanceof BankUnavailableError || err instanceof BankResultUnknownError) {
          logger.warn({ err: err.message }, 'refund-sender: banka cevap vermedi, sonraki turda');
          break;
        }
        // Beklenmeyen hata: diğer iadeleri bekletmesin
        logger.error(
          { refundId: refund.id, err: err.message },
          'refund-sender: iade gönderilemedi',
        );
      }
    }
    return sent;
  }

  /** İstek anında hemen dene. Hata FIRLATMAZ: olmazsa iade "pending" kalır, işçi sonra dener. */
  async function sendNow(refundId) {
    try {
      const refund = await refundRepository.findToSend(refundId);
      // Capture bankaya henüz iletilmemiş → banka reddederdi. İletilince işçi gönderecek.
      if (refund.paymentIntent.pendingBankAction) return;
      await send(refund);
    } catch (err) {
      logger.warn(
        { refundId, err: err.message },
        'iade bankaya hemen gönderilemedi, refund-sender tekrar deneyecek',
      );
    }
  }

  const task = createPeriodicTask({ run: sendOnce, intervalMs, logger });

  return { sendOnce, sendNow, start: task.start, stop: task.stop };
}
