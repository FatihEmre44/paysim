import { Router } from 'express';
import { requireGatewayIdentity } from '@paymentsim/http';

/** İade endpoint'leri. payment-intents gibi: sadece gateway'den, API key'i doğrulanmış olarak. */
export function createRefundRouter({ internalToken, refundController }) {
  const router = Router();

  router.use(requireGatewayIdentity(internalToken));

  router.post('/', refundController.create);
  router.get('/:id', refundController.get);

  return router;
}
