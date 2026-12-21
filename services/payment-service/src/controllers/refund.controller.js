import { z } from 'zod';
import { requireIdempotencyKey } from '../lib/idempotency-key.js';

const createSchema = z.object({
  paymentIntentId: z.string({ error: 'paymentIntentId zorunlu' }).min(1).max(100),
  // Kuruş. Yazılmazsa kalan tutarın tamamı iade edilir.
  amount: z
    .number({ error: 'amount sayı olmalı' })
    .int('amount kuruş cinsinden tam sayı olmalı (50 TL = 5000)')
    .positive("amount 0'dan büyük olmalı")
    .optional(),
});

export function createRefundController({ refundService }) {
  return {
    /**
     * POST /refunds   { "paymentIntentId": "pi_...", "amount": 3000 }
     *   Header: Idempotency-Key
     *
     *   → 201 status "succeeded"   (banka iadeyi yaptı)
     *   → 201 status "pending"     (banka cevap vermedi, arka planda tekrar denenecek)
     *   → 201 status "failed"      (banka kesin reddetti, failureCode dolu)
     *   → 404 payment_intent_not_found
     *   → 409 payment_intent_unexpected_state   (para çekilmemiş)
     *   → 409 refund_amount_exceeds_remaining   (kalan tutarı aşıyor)
     */
    async create(req, res) {
      const idempotencyKey = requireIdempotencyKey(req);
      const input = createSchema.parse(req.body);

      const result = await refundService.create(req.merchantId, input, idempotencyKey);

      if (result.replayed) res.set('Idempotent-Replayed', 'true');
      res.status(result.status).json(result.body);
    },

    /** GET /refunds/:id → 200 | 404 refund_not_found (yoksa VEYA başka kafeninse) */
    async get(req, res) {
      res.json(await refundService.get(req.merchantId, req.params.id));
    },
  };
}
