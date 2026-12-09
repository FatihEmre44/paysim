import { createHash } from 'node:crypto';
import { AppError } from '@paymentsim/http';
import { Prisma } from '../../generated/prisma/index.js';

// Etiketler 24 saat geçerli; sonra aynı etiket yeni bir istek sayılır
const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Idempotency-Key mantığı: "aynı etiketle gelen işi BİR kez yap".
 *
 *   const result = await idempotency.run(
 *     { merchantId, key, endpoint: 'POST /payment-intents', request: input },
 *     async (tx) => {
 *       ...asıl iş (tx ile)...
 *       return { status: 201, body: {...} };
 *     },
 *   );
 *
 * Etiket kontrolü, asıl iş ve cevabın kaydı TEK transaction'da:
 *   - asıl iş yapıldı ama cevap kaydedilemedi → olamaz (ikisi birden geri alınır)
 *   - cevap kaydedildi ama iş yapılmadı        → olamaz
 * Bu yüzden Redis'te değil, iş verisiyle aynı yerde (Postgres) tutuyoruz.
 */
export function createIdempotency(prisma) {
  async function attempt({ merchantId, key, endpoint, request }, work) {
    const requestHash = hashRequest(request);

    return prisma.$transaction(async (tx) => {
      // Birincil anahtar (merchantId, key) olduğu için arama İKİSİYLE birlikte.
      // Başka kafenin aynı isimli etiketi burada hiç görünmez.
      const where = { merchantId_key: { merchantId, key } };
      const existing = await tx.idempotencyKey.findUnique({ where });

      if (existing && !isExpired(existing)) {
        // Aynı etiket ama FARKLI istek → kafenin kodunda hata var, sessizce geçme
        if (existing.endpoint !== endpoint || existing.requestHash !== requestHash) {
          throw new AppError(
            422,
            'idempotency_key_reused',
            'Bu Idempotency-Key daha önce farklı bir istekle kullanılmış',
          );
        }

        // Aynı etiket, aynı istek → işi tekrar yapma, eski cevabı aynen ver
        return { status: existing.responseStatus, body: existing.responseBody, replayed: true };
      }

      // Süresi dolmuş eski kayıt varsa sil; bu istek yeni sayılır
      if (existing) await tx.idempotencyKey.delete({ where });

      // Asıl iş
      const result = await work(tx);

      // Cevabı sakla. Aynı etiketle eşzamanlı başka bir istek bizden önce kaydettiyse
      // burada birincil anahtar çakışır (P2002) → bütün transaction geri alınır,
      // yani bizim oluşturduğumuz ödeme de silinir. Aşağıda run() bunu yakalıyor.
      await tx.idempotencyKey.create({
        data: {
          merchantId,
          key,
          endpoint,
          requestHash,
          responseStatus: result.status,
          responseBody: result.body,
        },
      });

      return { ...result, replayed: false };
    });
  }

  return {
    async run(params, work) {
      try {
        return await attempt(params, work);
      } catch (err) {
        // Aynı etiketle iki istek AYNI ANDA geldi, öbürü kazandı.
        // Bir kez daha dene: bu sefer kazananın kaydını bulup onun cevabını döneceğiz.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          return attempt(params, work);
        }
        throw err;
      }
    },
  };
}

/** İsteğin parmak izi. Aynı içerik → aynı hash, bir harf farklı → bambaşka hash. */
function hashRequest(request) {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex');
}

function isExpired(record) {
  return Date.now() - record.createdAt.getTime() > TTL_MS;
}
