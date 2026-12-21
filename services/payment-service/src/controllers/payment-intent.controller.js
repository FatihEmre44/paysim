import { AppError } from '@paymentsim/http';
import { z } from 'zod';

const createSchema = z.object({
  // Kuruş cinsinden tam sayı. Üst sınır: 1.000.000,00 TL (simülasyon için makul bir tavan)
  amount: z
    .number({ error: 'amount zorunlu ve sayı olmalı' })
    .int('amount kuruş cinsinden tam sayı olmalı (50 TL = 5000)')
    .positive("amount 0'dan büyük olmalı")
    .max(100_000_000, 'amount en fazla 1.000.000,00 TL (100000000) olabilir'),
  description: z.string().trim().min(1, 'description boş olamaz').max(500).optional(),
  // automatic (varsayılan): onayda para hemen çekilir. manual: sadece bloke, sonra capture/cancel.
  captureMethod: z
    .enum(['automatic', 'manual'], { error: "captureMethod 'automatic' veya 'manual' olmalı" })
    .optional(),
});

const confirmSchema = z.object({
  card: z.object(
    {
      number: z.string().regex(/^\d{16}$/, 'card.number 16 haneli, boşluksuz olmalı'),
      expMonth: z.number().int().min(1).max(12),
      expYear: z.number().int().min(2000).max(2100),
      cvc: z.string().regex(/^\d{3}$/, 'card.cvc 3 haneli olmalı'),
    },
    { error: 'card zorunlu' },
  ),
});

export function createPaymentIntentController({ paymentIntentService }) {
  return {
    /**
     * POST /payment-intents   { "amount": 5000, "description": "2 kahve" }
     *   Header: Idempotency-Key: <kafenin ürettiği benzersiz etiket>
     *
     *   → 201 { id: "pi_...", amount, currency, description, status: "requires_payment_method", ... }
     *   → 201 + "Idempotent-Replayed: true"   (aynı etiket tekrar geldi, ilk cevap aynen döndü)
     *   → 400 idempotency_key_required
     *   → 422 idempotency_key_reused          (aynı etiket, farklı istek)
     */
    async create(req, res) {
      const idempotencyKey = requireIdempotencyKey(req);
      const input = createSchema.parse(req.body);

      const result = await paymentIntentService.create(req.merchantId, input, idempotencyKey);

      // Kafe isterse cevabın tekrar mı, yeni mi olduğunu bu header'dan anlayabilir (Stripe'taki gibi)
      if (result.replayed) res.set('Idempotent-Replayed', 'true');

      res.status(result.status).json(result.body);
    },

    /**
     * GET /payment-intents/:id
     *   → 200 { ... }
     *   → 404 payment_intent_not_found   (yoksa VEYA başka kafenin ödemesiyse)
     */
    async get(req, res) {
      const paymentIntent = await paymentIntentService.get(req.merchantId, req.params.id);

      res.json(paymentIntent);
    },

    /**
     * POST /payment-intents/:id/confirm
     *   { "card": { "number": "4242424242424242", "expMonth": 12, "expYear": 2030, "cvc": "123" } }
     *   Header: Idempotency-Key
     *
     *   → 200 status "succeeded"                                   (onay)
     *   → 200 status "requires_payment_method" + lastPaymentError  (ret — başka kartla denenebilir)
     *   → 404 payment_intent_not_found
     *   → 409 payment_intent_unexpected_state  (zaten onaylanmış / iptal / şu an işleniyor)
     *   → 502 bank_unavailable                 (bankaya ulaşılamadı, ödeme geri alındı)
     */
    async confirm(req, res) {
      const idempotencyKey = requireIdempotencyKey(req);
      const { card } = confirmSchema.parse(req.body);

      const result = await paymentIntentService.confirm(
        req.merchantId,
        req.params.id,
        card,
        idempotencyKey,
      );

      if (result.replayed) res.set('Idempotent-Replayed', 'true');

      res.status(result.status).json(result.body);
    },

    /**
     * POST /payment-intents/:id/capture   (gövde yok, Idempotency-Key yok)
     *   → 200 status "succeeded"               (bloke çekildi; tekrar gelirse yine 200)
     *   → 404 payment_intent_not_found
     *   → 409 payment_intent_unexpected_state  (requires_capture değil: iptal edilmiş, automatic...)
     */
    async capture(req, res) {
      const paymentIntent = await paymentIntentService.capture(req.merchantId, req.params.id);

      res.json(paymentIntent);
    },

    // Gövde yok, Idempotency-Key yok: sadece URL'deki id. requires_capture'da bloke kaldırılır (void).
    async cancel(req, res) {
      const paymentIntent = await paymentIntentService.cancel(req.merchantId, req.params.id);

      res.json(paymentIntent);
    },
  };
}

/** Idempotency-Key header'ı zorunlu (ARCHITECTURE.md 8.3). Genelde bir UUID olur. */
function requireIdempotencyKey(req) {
  const key = req.get('idempotency-key');

  if (!key) {
    throw new AppError(
      400,
      'idempotency_key_required',
      "Idempotency-Key header'ı gerekli (ör. rastgele bir UUID)",
    );
  }
  if (key.length > 255) {
    throw new AppError(
      400,
      'idempotency_key_too_long',
      'Idempotency-Key en fazla 255 karakter olabilir',
    );
  }

  return key;
}
