import { Router } from 'express';

/**
 * ROUTE katmanı: sadece "hangi URL hangi controller fonksiyonuna gider" bilgisi.
 */
export function createMerchantRouter({ merchantController }) {
  const router = Router();

  router.post('/merchants', merchantController.register);

  return router;
}
