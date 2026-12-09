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
