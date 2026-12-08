import { z } from 'zod';

const verifySchema = z.object({
  apiKey: z.string({ error: 'apiKey zorunlu' }).min(1, 'apiKey boş olamaz'),
});

export function createApiKeyController({ apiKeyService }) {
  return {
    /**
     * POST /internal/api-keys/verify   { "apiKey": "sk_test_..." }
     *   → 200 { "merchantId": "mer_..." }
     *   → 401 invalid_api_key
     */
    async verify(req, res) {
      const { apiKey } = verifySchema.parse(req.body);

      const result = await apiKeyService.verify(apiKey);

      res.json(result);
    },
  };
}
