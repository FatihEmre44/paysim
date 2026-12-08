import { AppError } from '@paymentsim/http';

/**
 * Rate limit middleware'i oluşturur — "sabit pencere" (fixed window) yöntemi.
 *
 * Zamanı sabit dilimlere böleriz (örn. 60 saniyelik). Her kişi + her dilim için
 * Redis'te bir sayaç tutarız:
 *
 *   ratelimit:merchant:mer_7d81:29424113  →  37     (bu dakika 37 istek attı)
 *
 * Her istekte sayacı 1 artırırız (INCR). Sayaç limiti geçtiyse → 429.
 * Dakika bitince yeni dilimin numarası değişir → yeni sayaç → sıfırdan başlar.
 * Eski sayaçları Redis süre dolunca (EXPIRE) kendisi siler.
 *
 *   name     → limitin adı (Redis anahtarında ayırt etmek için): 'merchant', 'signup'
 *   limit    → bir dilimde izin verilen en fazla istek
 *   identify → isteğin "kime" ait sayıldığı: merchantId ya da IP adresi
 */
export function createRateLimiter({ redis, logger, name, limit, windowSeconds = 60, identify }) {
  return async function rateLimit(req, res, next) {
    const now = Math.floor(Date.now() / 1000); // saniye
    const window = Math.floor(now / windowSeconds); // şu anki dilimin numarası
    const resetInSeconds = (window + 1) * windowSeconds - now; // dilimin bitmesine kalan

    const key = `ratelimit:${name}:${identify(req)}:${window}`;

    let count;
    try {
      // MULTI: iki komutu tek seferde gönder. INCR yeni sayıyı döner (yoksa 0'dan başlatır).
      const [newCount] = await redis
        .multi()
        .incr(key)
        .expire(key, windowSeconds) // dilim bitince sayaç kendiliğinden silinsin
        .exec();
      count = Number(newCount);
    } catch (err) {
      // Redis çalışmıyor → sayamıyoruz → İZİN VER (fail open).
      // Rate limit bir koruyucu; koruyucu bozuldu diye bütün sistemi durdurmayız.
      logger.warn({ err: err.message, limiter: name }, 'rate limit atlandı (redis yok)');
      return next();
    }

    // Kafe kendi durumunu görebilsin diye standart header'lar
    res.set('RateLimit-Limit', String(limit));
    res.set('RateLimit-Remaining', String(Math.max(0, limit - count)));
    res.set('RateLimit-Reset', String(resetInSeconds));

    if (count > limit) {
      res.set('Retry-After', String(resetInSeconds)); // "şu kadar saniye sonra tekrar dene"
      throw new AppError(
        429,
        'rate_limit_exceeded',
        `Çok fazla istek. ${resetInSeconds} saniye sonra tekrar deneyin.`,
      );
    }

    next();
  };
}
