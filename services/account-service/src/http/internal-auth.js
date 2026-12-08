import { timingSafeEqual } from 'node:crypto';
import { AppError } from './errors.js';

/**
 * /internal/... endpoint'lerini koruyan middleware.
 *
 * Sadece gateway (ve ileride diğer servislerimiz) bu endpoint'leri çağırabilmeli.
 * Hepsi .env'de aynı gizli INTERNAL_TOKEN değerini bilir ve isteğe şu header'ı ekler:
 *
 *   x-internal-token: <INTERNAL_TOKEN>
 *
 * Header yoksa veya yanlışsa → 403 Forbidden.
 */
export function requireInternalToken(expectedToken) {
  const expected = Buffer.from(expectedToken);

  return function internalAuth(req, _res, next) {
    const given = Buffer.from(req.get('x-internal-token') ?? '');

    // Neden `given === expected` değil de timingSafeEqual?
    // Normal karşılaştırma ilk farklı karakterde DURUR. Saldırgan cevap süresini
    // milisaniye milisaniye ölçerek token'ı karakter karakter tahmin edebilir (timing attack).
    // timingSafeEqual her zaman bütün byte'ları karşılaştırır → süre hiçbir şey ele vermez.
    // (Uzunluklar farklıysa timingSafeEqual hata fırlatır; o yüzden önce uzunluğa bakıyoruz.)
    const ok = given.length === expected.length && timingSafeEqual(given, expected);

    if (!ok) {
      return next(new AppError(403, 'forbidden', 'Bu endpoint sadece iç servislere açık'));
    }
    next();
  };
}
