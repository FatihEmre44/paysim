import { AppError } from '@paymentsim/http';
import { newId } from '../lib/ids.js';

/**
 * SERVICE: iadeler. Çekilmiş paranın tamamını ya da bir kısmını müşteriye geri ver.
 */
export function createRefundService({
  refundRepository,
  paymentIntentRepository,
  refundSender, // iadeyi bankaya gönderir (workers/refund-sender.js)
  idempotency,
  logger,
}) {
  /**
   * Payı ayır + iade kaydını "pending" yaz (tx'in içinde, bankaya gitmeden ÖNCE).
   * Bankadan sonra servis çökse bile iade kayıtlı → işçi aynı refundId ile devam eder.
   */
  async function reserveAndCreate(merchantId, input, tx) {
    const { paymentIntentId } = input;
    const paymentIntent = await paymentIntentRepository.findForMerchant(
      paymentIntentId,
      merchantId,
      tx,
    );
    if (!paymentIntent) {
      throw new AppError(404, 'payment_intent_not_found', 'Ödeme bulunamadı');
    }
    if (paymentIntent.status !== 'succeeded') {
      throw new AppError(
        409,
        'payment_intent_unexpected_state',
        `Bu ödeme "${paymentIntent.status}" durumunda, iade edilemez`,
      );
    }

    const remaining = paymentIntent.amount - paymentIntent.amountRefunded;
    const amount = input.amount === undefined ? remaining : BigInt(input.amount);

    // `remaining` az önce okundu, eskimiş olabilir. Asıl kontrol reserve'deki koşullu UPDATE'te.
    const reserved =
      amount > 0n && (await refundRepository.reserve({ paymentIntentId, merchantId, amount }, tx));
    if (!reserved) {
      throw new AppError(
        409,
        'refund_amount_exceeds_remaining',
        'İade tutarı, ödemenin iade edilebilir kalan tutarını aşıyor',
      );
    }

    return refundRepository.create({ id: newId('ref'), paymentIntentId, amount }, tx);
  }

  async function get(merchantId, id) {
    const refund = await refundRepository.findForMerchant(id, merchantId);
    if (!refund) throw new AppError(404, 'refund_not_found', 'İade bulunamadı');
    return toResponse(refund);
  }

  return {
    get,

    /**
     * Döner: { status, body, replayed }
     *
     *   1. Payı ayır + iade kaydı + etiket → KAYDET (tek transaction)
     *   2. Bankaya gönder (transaction DIŞINDA). Banka kapalıysa iade "pending" kalır.
     *   3. İadenin GÜNCEL hâlini dön: succeeded / failed / pending
     *
     * Aynı etiket tekrar gelirse yeni iade açılmaz; aynı iadenin güncel hâli döner
     * (ilk cevap "pending" idiyse tekrar soran kafe "succeeded" görebilir).
     */
    async create(merchantId, input, idempotencyKey) {
      const params = {
        merchantId,
        key: idempotencyKey,
        endpoint: 'POST /refunds',
        request: input,
      };

      let result;
      try {
        result = await idempotency.run(params, async (tx) => {
          const refund = await reserveAndCreate(merchantId, input, tx);
          return { status: 201, body: toResponse(refund) };
        });
      } catch (err) {
        // Aynı etiketle iki istek AYNI ANDA geldiyse: birincisi payı ayırdı, ikincisi "tutar aşıldı"
        // gördü. Bu gerçek bir hata değil → etikete tekrar bak, varsa birincinin iadesini dön.
        if (err?.code !== 'refund_amount_exceeds_remaining') throw err;
        result = await idempotency.check(params);
        if (!result) throw err;
      }

      const refundId = result.body.id;
      if (!result.replayed) {
        logger.info(
          { refundId, paymentIntentId: input.paymentIntentId, amount: result.body.amount },
          'iade oluşturuldu',
        );
        await refundSender.sendNow(refundId);
      }

      return { ...result, body: await get(merchantId, refundId) };
    },
  };
}

function toResponse(refund) {
  return {
    id: refund.id,
    paymentIntentId: refund.paymentIntentId,
    amount: Number(refund.amount),
    status: refund.status,
    failureCode: refund.failureCode,
    createdAt: refund.createdAt,
  };
}
