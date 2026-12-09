import { Router } from 'express';

/**
 * GET /health → servis ayakta mı?
 * Docker, load balancer gibi araçlar bu endpoint'i yoklayarak servisin
 * yaşayıp yaşamadığını kontrol eder.
 */
export function createHealthRouter() {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  return router;
}
