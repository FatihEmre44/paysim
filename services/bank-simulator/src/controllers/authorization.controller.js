import { z } from 'zod';

const authorizeSchema = z.object({
  reference: z.string().min(1, 'reference boş olamaz').max(100),
  cardNumber: z.string().regex(/^\d{16}$/, 'cardNumber 16 haneli, boşluksuz olmalı'),
  expMonth: z.number().int().min(1).max(12),
  expYear: z.number().int().min(2000).max(2100),
  cvc: z.string().regex(/^\d{3}$/, 'cvc 3 haneli olmalı'),
  amount: z.number().int().positive("amount 0'dan büyük olmalı"), // kuruş
  // true (varsayılan): para hemen çekilir. false: sadece bloke, sonra capture veya void gelir.
  capture: z.boolean().default(true),
});

const referenceSchema = z.string().min(1, 'reference boş olamaz').max(100);

// İade: hangi çekim URL'den, iade ID'si ve tutar gövdeden
const refundSchema = z.object({
  authorizationReference: referenceSchema,
  refundId: z.string().min(1, 'refundId boş olamaz').max(100),
  amount: z.number().int().positive("amount 0'dan büyük olmalı"), // kuruş
});

// Reconciliation sorgusu: reference URL'den, last4 ve amount gövdeden gelir
const resolveSchema = z.object({
  reference: z.string().min(1, 'reference boş olamaz').max(100),
  last4: z.string().regex(/^\d{4}$/, 'last4 4 haneli olmalı'),
  amount: z.number().int().positive("amount 0'dan büyük olmalı"), // kuruş
});

export function createAuthorizationController({ authorizationService }) {
  return {
    /**
     * POST /internal/authorize
     *   { reference, cardNumber, expMonth, expYear, cvc, amount }
     *
     *   → 200 { authorizationId, approved: true }
     *   → 200 { authorizationId, approved: false, declineCode }   ← ret de 200
     *   → 400 validation_error   (istek bozuk)
     *   → 409 reference_conflict (aynı reference farklı istekle)
     */
    async authorize(req, res) {
      const input = authorizeSchema.parse(req.body);

      const result = await authorizationService.authorize(input);

      res.json(result);
    },

    /**
     * POST /internal/authorizations/:reference
     *   { last4, amount }
     *
     * "Bu reference'a ne oldu?" — GET değil POST, çünkü banka kaydı bulamazsa
     * deftere "reddedildi" satırı YAZAR (sadece okumuyor).
     *
     *   → 200 { authorizationId, approved: true }
     *   → 200 { authorizationId, approved: false, declineCode }
     *          (hiç görülmemişse declineCode: 'expired_attempt_time')
     *   → 400 validation_error
     *   → 409 reference_conflict (bu reference başka tutar/kartla kullanılmış)
     */
    async resolve(req, res) {
      const input = resolveSchema.parse({ ...req.body, reference: req.params.reference });

      const result = await authorizationService.resolve(input);

      res.json(result);
    },

    /**
     * POST /internal/authorizations/:reference/capture   (gövde yok)
     *   → 200 { authorizationId, status: 'captured' }   (tekrar gelirse yine 200)
     *   → 404 authorization_not_found
     *   → 409 authorization_declined | authorization_released
     */
    async capture(req, res) {
      const reference = referenceSchema.parse(req.params.reference);
      res.json(await authorizationService.capture(reference));
    },

    /**
     * POST /internal/authorizations/:reference/void   (gövde yok)
     *   → 200 { authorizationId, status: 'released' }   (tekrar gelirse yine 200)
     *   → 404 authorization_not_found
     *   → 409 authorization_declined | authorization_captured
     */
    async void(req, res) {
      const reference = referenceSchema.parse(req.params.reference);
      res.json(await authorizationService.void(reference));
    },

    /**
     * POST /internal/authorizations/:reference/refunds
     *   { refundId, amount }
     *
     *   → 200 { bankRefundId, approved: true }
     *   → 200 { bankRefundId, approved: false, declineCode }   ← kesin ret de 200
     *   → 404 authorization_not_found
     *   → 409 refund_conflict (aynı refundId farklı istekle)
     */
    async refund(req, res) {
      const input = refundSchema.parse({
        ...req.body,
        authorizationReference: req.params.reference,
      });
      res.json(await authorizationService.refund(input));
    },
  };
}
