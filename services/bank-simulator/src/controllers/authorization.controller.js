import { z } from 'zod';

const authorizeSchema = z.object({
  reference: z.string().min(1, 'reference boş olamaz').max(100),
  cardNumber: z.string().regex(/^\d{16}$/, 'cardNumber 16 haneli, boşluksuz olmalı'),
  expMonth: z.number().int().min(1).max(12),
  expYear: z.number().int().min(2000).max(2100),
  cvc: z.string().regex(/^\d{3}$/, 'cvc 3 haneli olmalı'),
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
  };
}
