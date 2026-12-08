import { Router } from 'express';
import { requireInternalToken } from '../http/internal-auth.js';

/**
 * Sadece iç servislerin (gateway vb.) çağırabileceği endpoint'ler.
 * app.js'te '/internal' altına bağlanır → buradaki '/api-keys/verify'
 * dışarıdan '/internal/api-keys/verify' olarak görünür.
 *
 * router.use(...) bu router'daki BÜTÜN endpoint'lerin önüne token kontrolünü koyar.
 * Yeni bir iç endpoint eklediğimizde korumayı unutma ihtimali kalmaz.
 */
export function createInternalRouter({ internalToken, apiKeyController }) {
  const router = Router();

  router.use(requireInternalToken(internalToken));

  router.post('/api-keys/verify', apiKeyController.verify);

  return router;
}
