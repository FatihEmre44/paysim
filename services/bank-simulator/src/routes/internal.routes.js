import { Router } from 'express';
import { requireInternalToken } from '@paymentsim/http';

/**
 * Bankanın BÜTÜN endpoint'leri iç endpoint: sadece payment-service çağırır.
 * app.js'te '/internal' altına bağlanır → '/authorize' dışarıdan '/internal/authorize'.
 */
export function createInternalRouter({ internalToken, authorizationController }) {
  const router = Router();

  router.use(requireInternalToken(internalToken));

  router.post('/authorize', authorizationController.authorize);

  return router;
}
