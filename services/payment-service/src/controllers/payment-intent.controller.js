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
     *   → 201 { id: "pi_...", amount, currency, description, status: "requires_payment_method", ... }
     */
    async create(req, res) {
      const input = createSchema.parse(req.body);

      const paymentIntent = await paymentIntentService.create(req.merchantId, input);

      res.status(201).json(paymentIntent);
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
