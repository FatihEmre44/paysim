import { createHash } from 'node:crypto';
import { AppError } from '@paymentsim/http';
import { Prisma } from '../../generated/prisma/index.js';

// Etiketler 24 saat geçerli; sonra aynı etiket yeni bir istek sayılır
const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Idempotency-Key mantığı: "aynı etiketle gelen işi BİR kez yap".
 *
 * İki kullanım şekli var:
 *
 * 1) run(params, work) — işin tamamı tek transaction'a sığıyorsa (ödeme oluşturma):
 *      const result = await idempotency.run(params, async (tx) => ({ status: 201, body }));
 *
 * 2) check + commit — işin ortasında başka bir servis çağrılıyorsa (confirm → banka):
 *      const replay = await idempotency.check(params);   // daha önce cevaplandı mı?
 *      if (replay) return replay;
 *      ...bankaya sor (transaction DIŞINDA)...
 *      return idempotency.commit(params, async (tx) => ({ status: 200, body }));
 *
 *    Neden ayrı? Bir veritabanı transaction'ını ağ isteği (banka) boyunca açık tutmak kötü bir
 *    fikir: banka 5 saniye beklerse veritabanı da 5 saniye kilitli kalır.
 *
 * params = { merchantId, key, endpoint: 'POST /payment-intents', request: {...} }
 */
export function createIdempotency(prisma) {
  /** Daha önce cevaplanmışsa { status, body, replayed: true }, yoksa null. Farklı istekse 422. */
  async function check({ merchantId, key, endpoint, request }) {
    const where = { merchantId_key: { merchantId, key } };
    const existing = await prisma.idempotencyKey.findUnique({ where });

    if (!existing) return null;

    // Süresi dolmuş → sil, bu istek yeni sayılır
    if (isExpired(existing)) {
      await prisma.idempotencyKey.deleteMany({ where: { merchantId, key } });
      return null;
    }

    // Aynı etiket ama FARKLI istek → kafenin kodunda hata var, sessizce geçme
    if (existing.endpoint !== endpoint || existing.requestHash !== hashRequest(request)) {
      throw new AppError(
        422,
        'idempotency_key_reused',
        'Bu Idempotency-Key daha önce farklı bir istekle kullanılmış',
      );
    }

    // Aynı etiket, aynı istek → işi tekrar yapma, eski cevabı aynen ver
    return { status: existing.responseStatus, body: existing.responseBody, replayed: true };
  }

  /**
   * Son işi yapıp cevabı kaydeder — İKİSİ TEK transaction'da.
   * Aynı etiketle başka bir istek bizden önce kaydettiyse birincil anahtar çakışır (P2002)
   * ve work() içinde yapılan her şey geri alınır.
   */
  async function commit({ merchantId, key, endpoint, request }, work) {
    return prisma.$transaction(async (tx) => {
      const result = await work(tx);

      await tx.idempotencyKey.create({
        data: {
          merchantId,
          key,
          endpoint,
          requestHash: hashRequest(request),
          responseStatus: result.status,
          responseBody: result.body,
        },
      });

      return { ...result, replayed: false };
    });
  }

  return {
    check,
    commit,

    async run(params, work) {
      const replay = await check(params);
      if (replay) return replay;

      try {
        return await commit(params, work);
      } catch (err) {
        // Aynı etiketle iki istek AYNI ANDA geldi, öbürü kazandı (bizimki geri alındı).
        // Kazananın kaydedilmiş cevabını dön.
        if (isKeyConflict(err)) return check(params);
        throw err;
      }
    },
  };
}

/** commit'in hatası "bu etiket defterde zaten var" (P2002: birincil anahtar çakıştı) mı? */
export function isKeyConflict(err) {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/** İsteğin parmak izi. Aynı içerik → aynı hash, bir harf farklı → bambaşka hash. */
function hashRequest(request) {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex');
}

function isExpired(record) {
  return Date.now() - record.createdAt.getTime() > TTL_MS;
}
