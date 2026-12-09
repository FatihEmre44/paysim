import { AppError } from '@paymentsim/http';
import { newId } from '../lib/ids.js';

/**
 * SERVICE: ödeme niyetleriyle ilgili iş kuralları.
 * (confirm ve cancel sonraki parçalarda buraya eklenecek.)
 */
export function createPaymentIntentService({ paymentIntentRepository, idempotency, logger }) {
  return {
    /**
     * Döner: { status, body, replayed }
     *   replayed = true → bu etiketle daha önce oluşturulmuştu, eski cevap döndü
     */
    async create(merchantId, input, idempotencyKey) {
      return idempotency.run(
        { merchantId, key: idempotencyKey, endpoint: 'POST /payment-intents', request: input },
        // Bu fonksiyon SADECE etiket yeniyse çalışır
        async (tx) => {
          const paymentIntent = await paymentIntentRepository.create(
            {
              id: newId('pi'),
              merchantId, // URL'den/body'den DEĞİL, gateway'in doğruladığı kimlikten
              amount: BigInt(input.amount),
              description: input.description ?? null,
              // status yazmıyoruz → şemadaki varsayılan: requires_payment_method
            },
            tx, // idempotency kaydıyla AYNI transaction'da
          );

          logger.info(
            { paymentIntentId: paymentIntent.id, merchantId, amount: input.amount },
            'ödeme niyeti oluşturuldu',
          );

          return { status: 201, body: toResponse(paymentIntent) };
        },
      );
    },

    async get(merchantId, id) {
      const paymentIntent = await paymentIntentRepository.findForMerchant(id, merchantId);

      // Yok da olabilir, başka kafenin de olabilir — ikisine de AYNI cevap
      if (!paymentIntent) {
        throw new AppError(404, 'payment_intent_not_found', 'Ödeme bulunamadı');
      }

      return toResponse(paymentIntent);
    },
  };
}

/**
 * Veritabanı satırını API cevabına çevirir.
 * - amount BigInt → Number (JSON BigInt'i desteklemez)
 * - merchantId cevapta yok: kafe zaten kendisinin kim olduğunu biliyor
 */
function toResponse(paymentIntent) {
  return {
    id: paymentIntent.id,
    amount: Number(paymentIntent.amount),
    currency: paymentIntent.currency,
    description: paymentIntent.description,
    status: paymentIntent.status,
    createdAt: paymentIntent.createdAt,
  };
}
