import { AppError } from '@paymentsim/http';
import { Prisma } from '../../generated/prisma/index.js';
import { newId } from '../lib/ids.js';

/**
 * SERVICE: "Bu karttan şu kadar çekebilir miyim?" sorusunun cevabı.
 *
 * Sonuç her zaman bir cevaptır — onay veya ret. Ret bir HATA değildir.
 * Hata (exception) sadece gerçekten bir şey bozulduğunda fırlatılır.
 */
export function createAuthorizationService({ cardRepository, authorizationRepository, logger }) {
  return {
    async authorize(input) {
      // 1) Bu reference'ı daha önce gördük mü? Gördüysek tekrar çekim YAPMA, ilk cevabı ver.
      //    (payment-service cevabı alamayıp aynı isteği tekrar gönderdiyse buraya düşer.)
      const previous = await authorizationRepository.findByReference(input.reference);
      if (previous) return replay(previous, authorizeFingerprint(input));

      // 2) Kartı bul ve kurallara bak
      const card = await cardRepository.findByNumber(input.cardNumber);
      const declineCode = checkCard(card, input, new Date());

      const authorization = {
        id: newId('auth'),
        reference: input.reference,
        cardId: card ? card.id : null, // bilinmeyen kartta bağlanacak kart yok
        last4: input.cardNumber.slice(-4), // numaranın TAMAMINI bu tabloya yazmıyoruz
        amount: BigInt(input.amount),
      };

      // 3) Kaydet (ve onaysa limiti düşür)
      let saved;
      try {
        if (declineCode) {
          saved = await authorizationRepository.saveDeclined(authorization, declineCode);
        } else {
          saved = await authorizationRepository.approveIfFunds(authorization, card);
          if (!saved) {
            saved = await authorizationRepository.saveDeclined(authorization, 'insufficient_funds');
          }
        }
      } catch (err) {
        // Aynı reference'la İKİ istek AYNI ANDA geldiyse, ikisi de 1. adımda "görmedik" der.
        // Kaydı ilk yazan kazanır; ikincisi unique kuralına çarpar (P2002) ve transaction'ı
        // geri alınır (limit de geri gelir). Kaybeden, kazananın cevabını döndürür.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          const winner = await authorizationRepository.findByReference(input.reference);
          return replay(winner, authorizeFingerprint(input));
        }
        throw err;
      }

      logger.info(
        {
          authorizationId: saved.id,
          last4: saved.last4,
          amount: input.amount,
          approved: saved.approved,
          declineCode: saved.declineCode,
        },
        saved.approved ? 'çekim onaylandı' : 'çekim reddedildi',
      );

      return toResponse(saved);
    },

    /**
     * RECONCILIATION: "Bu reference'a ne oldu?" (payment-service cevabı alamadığı ödemeler için sorar)
     *
     *   defterde var → ilk cevabı ver (onaylandı / reddedildi)
     *   defterde yok → deftere "reddedildi" (expired_attempt_time) YAZ ve onu ver
     *
     * Neden sadece "yok" demiyoruz? İstek hâlâ yolda olabilir: biz "yok" dedikten sonra
     * bankaya ulaşırsa para çekilir, ama payment-service ödemeyi başarısız saymıştır.
     * Satırı yazınca reference KAPANIR: geç kalan istek 1. adımda bu satırı bulur,
     * para çekmeden "reddedildi" döner.
     *
     * input: { reference, last4, amount } — last4 ve amount'u payment-service gönderir,
     * çünkü tabloda zorunlular ve banka sadece reference'tan bunları bilemez.
     */
    async resolve(input) {
      const previous = await authorizationRepository.findByReference(input.reference);
      if (previous) return replay(previous, input);

      let saved;
      try {
        saved = await authorizationRepository.saveDeclined(
          {
            id: newId('auth'),
            reference: input.reference,
            cardId: null, // kart numarası bize gelmiyor, hangi karta bağlanacağını bilmiyoruz
            last4: input.last4,
            amount: BigInt(input.amount),
          },
          EXPIRED_ATTEMPT,
        );
      } catch (err) {
        // Geç kalan çekim isteğiyle AYNI ANDA geldik, ikimiz de "yok" gördük.
        // Kaydı ilk yazan kazanır; biz kaybettiysek kazananın cevabını veririz
        // (belki "onaylandı" — o zaman para gerçekten çekilmiştir).
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          const winner = await authorizationRepository.findByReference(input.reference);
          return replay(winner, input);
        }
        throw err;
      }

      logger.info(
        { authorizationId: saved.id, reference: saved.reference, last4: saved.last4 },
        'reference hiç görülmemiş, reddedildi olarak kapatıldı',
      );

      return toResponse(saved);
    },
  };
}

// İstek bankaya hiç ulaşmadı / reconciliation ondan önce davrandı → reference kapatıldı
const EXPIRED_ATTEMPT = 'expired_attempt_time';

/** authorize isteğinden, replay karşılaştırması için tutar + son 4 hane */
function authorizeFingerprint(input) {
  return { amount: input.amount, last4: input.cardNumber.slice(-4) };
}

/**
 * Kartın kurallara uyup uymadığına bakar. Sorun varsa ret kodunu, yoksa null döner.
 * Limit kontrolü burada YOK — o, race condition olmasın diye veritabanında yapılıyor.
 */
function checkCard(card, input, today) {
  if (!card) return 'incorrect_number';

  if (card.blocked) return 'card_declined';

  // Gönderilen son kullanma tarihi karttakiyle uyuşmuyorsa genel ret.
  // Gerçek bankalar da çoğu zaman nedenini söylemez (dolandırıcıya ipucu vermemek için).
  if (card.expMonth !== input.expMonth || card.expYear !== input.expYear) {
    return 'card_declined';
  }

  if (isExpired(card, today)) return 'expired_card';

  if (card.cvc !== input.cvc) return 'incorrect_cvc';

  return null;
}

/** Kart, son kullanma ayının SONUNA kadar geçerlidir: 12/2030 → 31 Aralık 2030'a kadar. */
function isExpired(card, today) {
  const year = today.getFullYear();
  const month = today.getMonth() + 1; // getMonth() 0'dan başlar (Ocak = 0)
  return card.expYear < year || (card.expYear === year && card.expMonth < month);
}

/**
 * Daha önce cevaplanmış bir reference tekrar geldi → ilk cevabı aynen ver.
 * Ama aynı reference FARKLI bir istekle (başka tutar/kart) geldiyse bu, çağıranın hatası:
 * sessizce eski cevabı dönmek yanlış bilgi vermek olurdu → 409.
 *
 * { amount, last4 }: hem authorize hem resolve isteği bu ikisini taşır.
 */
function replay(previous, { amount, last4 }) {
  const sameRequest = previous.amount === BigInt(amount) && previous.last4 === last4;

  if (!sameRequest) {
    throw new AppError(
      409,
      'reference_conflict',
      'Bu reference daha önce farklı bir istekle kullanılmış',
    );
  }

  return toResponse(previous);
}

function toResponse(authorization) {
  const response = { authorizationId: authorization.id, approved: authorization.approved };
  if (!authorization.approved) response.declineCode = authorization.declineCode;
  return response;
}
