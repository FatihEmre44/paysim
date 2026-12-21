import { AppError } from '@paymentsim/http';
import { BankResultUnknownError, BankUnavailableError } from '../clients/bank-client.js';
import { isKeyConflict } from '../lib/idempotency.js';
import { newId } from '../lib/ids.js';
import { addPaymentSucceededEvent } from '../lib/payment-events.js';

// Ret kodlarının kafeye gösterilecek açıklamaları
const DECLINE_MESSAGES = {
  card_declined: 'Kart reddedildi',
  insufficient_funds: 'Kartın limiti yetersiz',
  expired_card: 'Kartın süresi dolmuş',
  incorrect_cvc: 'CVC hatalı',
  incorrect_number: 'Kart numarası hatalı',
  bank_unavailable: 'Bankaya ulaşılamadı',
  // Reconciliation: istek bankaya hiç ulaşmamış, para çekilmedi
  expired_attempt_time: 'Ödeme bankaya ulaşmadı, tekrar deneyin',
};

/**
 * SERVICE: ödeme niyetleriyle ilgili iş kuralları.
 */
export function createPaymentIntentService({
  paymentIntentRepository,
  outboxRepository,
  transaction, // (fn) => prisma.$transaction(fn) — service prisma'yı doğrudan görmesin diye
  bankClient,
  bankSync, // capture/void kararlarını bankaya iletir (workers/bank-sync.js)
  idempotency,
  logger,
}) {
  return {
    /**
     * Döner: { status, body, replayed }
     *   replayed = true → bu etiketle daha önce oluşturulmuştu, eski cevap döndü
     */
    async create(merchantId, input, idempotencyKey) {
      return idempotency.run(
        { merchantId, key: idempotencyKey, endpoint: 'POST /payment-intents', request: input },
        // Bu fonksiyon SADECE etiket yeniyse çalışır
        async (tx) => {
          const paymentIntent = await paymentIntentRepository.create(
            {
              id: newId('pi'),
              merchantId, // URL'den/body'den DEĞİL, gateway'in doğruladığı kimlikten
              amount: BigInt(input.amount),
              description: input.description ?? null,
              captureMethod: input.captureMethod ?? 'automatic',
              // status yazmıyoruz → şemadaki varsayılan: requires_payment_method
            },
            tx, // idempotency kaydıyla AYNI transaction'da
          );

          logger.info(
            { paymentIntentId: paymentIntent.id, merchantId, amount: input.amount },
            'ödeme niyeti oluşturuldu',
          );

          return { status: 201, body: toResponse(paymentIntent) };
        },
      );
    },

    async get(merchantId, id) {
      const paymentIntent = await paymentIntentRepository.findForMerchant(id, merchantId);

      // Yok da olabilir, başka kafenin de olabilir — ikisine de AYNI cevap
      if (!paymentIntent) {
        throw new AppError(404, 'payment_intent_not_found', 'Ödeme bulunamadı');
      }

      return toResponse(paymentIntent);
    },

    /**
     * Ödemeyi kartla onayla. Döner: { status, body, replayed }
     *
     *   1. Etiket daha önce cevaplandı mı?          (idempotency.check)
     *   2. Ödeme var mı, bu kafenin mi?              (404)
     *   3. "processing"e geç + attempt oluştur      → KAYDET  (bankaya gitmeden ÖNCE)
     *   4. Bankaya sor                               (transaction DIŞINDA)
     *   5. Sonucu yaz + etiketin cevabını sakla      → KAYDET  (tek transaction)
     */
    async confirm(merchantId, id, card, idempotencyKey) {
      const last4 = card.number.slice(-4);

      const idempotencyParams = {
        merchantId,
        key: idempotencyKey,
        endpoint: `POST /payment-intents/${id}/confirm`,
        // Parmak izine kartın TAMAMI ve CVC girmiyor. Hash'lenmiş olsa bile kart numarası
        // veritabanına girmesin: kart numaraları tahmin edilerek hash'ten geri bulunabilir.
        request: { last4, expMonth: card.expMonth, expYear: card.expYear },
      };

      // 1) Bu etiketle daha önce cevap verdik mi?
      const replay = await idempotency.check(idempotencyParams);
      if (replay) return replay;

      // 2) Ödeme bu kafenin mi?
      const paymentIntent = await paymentIntentRepository.findForMerchant(id, merchantId);
      if (!paymentIntent) {
        throw new AppError(404, 'payment_intent_not_found', 'Ödeme bulunamadı');
      }

      // 3) "processing"e geç ve attempt oluştur — bankaya gitmeden ÖNCE kaydediyoruz.
      //    Bankadan sonra servis çökerse ödeme "processing"te takılı kalır ama ASLA iki kez çekilmez.
      const attempt = await paymentIntentRepository.startAttempt({
        paymentIntentId: id,
        merchantId,
        attempt: { id: newId('att'), cardBrand: cardBrand(card.number), cardLast4: last4 },
      });

      if (!attempt) {
        // Ödeme zaten onaylanmış, iptal edilmiş ya da şu an başka bir confirm işleniyor
        throw new AppError(
          409,
          'payment_intent_unexpected_state',
          `Bu ödeme "${paymentIntent.status}" durumunda, onaylanamaz`,
        );
      }

      // 4) Bankaya sor. reference = attempt ID'si → banka aynı reference'ı iki kez çekmez.
      let bankResult;
      try {
        bankResult = await authorizeWithRetry(bankClient, {
          reference: attempt.id,
          card,
          amount: Number(paymentIntent.amount),
          // manual → banka sadece bloke etsin, para kafe capture deyince çekilecek
          capture: paymentIntent.captureMethod === 'automatic',
        });
      } catch (err) {
        if (err instanceof BankResultUnknownError) {
          // Banka parayı çekmiş olabilir → GERİ ALMIYORUZ, ödeme "processing"te kalıyor.
          // Geri alsaydık kafe yeni bir attempt'le (yeni reference'la) tekrar dener, para iki kez çekilirdi.
          // Takılı kalan ödemeleri bankaya sorup düzeltmek: Faz 2 (reconciliation).
          logger.error(
            { paymentIntentId: id, attemptId: attempt.id, err: err.message },
            'bankanın cevabı alınamadı, ödeme processing durumunda bırakıldı',
          );
          throw new AppError(
            502,
            'bank_result_unknown',
            'Bankadan cevap alınamadı. Ödemenin durumunu daha sonra kontrol edin',
          );
        }

        if (!(err instanceof BankUnavailableError)) throw err;

        // Banka parayı KESİN çekmedi → ödemeyi geri al, kafe tekrar deneyebilsin (S2 kararı: a)
        // tx: finishAttempt iki yazma yapıyor (attempt + intent); arada kesilirse ödeme "processing"te takılı kalırdı
        await transaction((tx) =>
          paymentIntentRepository.finishAttempt(
            {
              paymentIntentId: id,
              attemptId: attempt.id,
              approved: false,
              declineCode: 'bank_unavailable',
              captureMethod: paymentIntent.captureMethod,
            },
            tx,
          ),
        );
        logger.warn(
          { paymentIntentId: id, attemptId: attempt.id, err: err.message },
          'bankaya ulaşılamadı',
        );
        throw new AppError(502, 'bank_unavailable', 'Bankaya şu anda ulaşılamıyor, tekrar deneyin');
      }

      logger.info(
        {
          paymentIntentId: id,
          attemptId: attempt.id,
          last4,
          approved: bankResult.approved,
          declineCode: bankResult.declineCode,
        },
        bankResult.approved ? 'ödeme başarılı' : 'ödeme reddedildi',
      );

      // Bankanın sonucunu yazar. HER ZAMAN bir transaction'ın içinden (tx ile) çağrılır.
      const saveResult = async (tx) => {
        const updated = await paymentIntentRepository.finishAttempt(
          {
            paymentIntentId: id,
            attemptId: attempt.id,
            approved: bankResult.approved,
            declineCode: bankResult.declineCode,
            bankAuthorizationId: bankResult.authorizationId,
            captureMethod: paymentIntent.captureMethod,
          },
          tx,
        );

        // manual ödemede onay = sadece bloke (requires_capture) → mektup capture'da yazılır
        if (updated.status === 'succeeded') {
          // account-service'e "ödeme başarılı" mektubu — ödemeyle AYNI transaction'da
          await addPaymentSucceededEvent(outboxRepository, updated, tx);
        }

        return updated;
      };

      // 5) Sonucu yaz ve etiketin cevabını sakla — ikisi tek transaction'da
      try {
        return await idempotency.commit(idempotencyParams, async (tx) => {
          const updated = await saveResult(tx);
          // Ret de 200: işlem tamamlandı, sonuç "ret" (S1 kararı: a). Kafe status'a bakmalı.
          return { status: 200, body: toResponse(updated) };
        });
      } catch (err) {
        if (!isKeyConflict(err)) throw err;

        // Kafe bu etiketi AYNI ANDA başka bir ödemede de kullanmış ve o bizden önce deftere yazmış.
        // Paket bozuldu, saveResult da geri alındı. AMA banka parayı çekti!
        // Sonucu etiketsiz ama yine tek pakette kaydet; yoksa ödeme "processing"te takılı kalır.
        await transaction((tx) => saveResult(tx));

        // Kafeye etiketin hatalı kullanıldığını söyle (check → 422 idempotency_key_reused)
        return idempotency.check(idempotencyParams);
      }
    },

    /**
     * CAPTURE: bloke edilen parayı çek. Idempotency-Key gerekmez: iki kez çekmek bir kez
     * çekmekle aynı (ikincisi koşullu UPDATE'te 0 satır görür, aynı cevabı alır).
     *   requires_capture         → succeeded, 200 (+ "ödeme başarılı" mektubu, + bankaya capture)
     *   zaten capture edilmiş    → 200 (aynı cevap)
     *   diğer durumlar           → 409
     *   yok / başka kafenin      → 404
     */
    async capture(merchantId, id) {
      // 1) Koşullu UPDATE + mektup, tek pakette. Kafenin bakiyesi BURADA artıyor (bloke değil, çekim).
      const captured = await transaction(async (tx) => {
        const updated = await paymentIntentRepository.capture(id, merchantId, tx);
        if (updated) await addPaymentSucceededEvent(outboxRepository, updated, tx);
        return updated;
      });

      if (captured) {
        logger.info({ paymentIntentId: id, merchantId }, 'bloke çekildi (capture)');
        // 2) Bankaya ilet. Banka kapalıysa hata yok: işaret kaldı, bank-sync sonra dener.
        await bankSync.syncNow(id);
      }

      // 3) Kazandık mı, zaten çekilmiş miydi, yoksa cancel mi önce davrandı? Son hâle bak.
      const paymentIntent = await paymentIntentRepository.findForMerchant(id, merchantId);
      if (!paymentIntent) {
        throw new AppError(404, 'payment_intent_not_found', 'Ödeme bulunamadı');
      }
      const alreadyCaptured =
        paymentIntent.status === 'succeeded' && paymentIntent.captureMethod === 'manual';
      if (!alreadyCaptured) {
        throw new AppError(
          409,
          'payment_intent_unexpected_state',
          `Bu ödeme "${paymentIntent.status}" durumunda, capture edilemez`,
        );
      }

      return toResponse(paymentIntent);
    },

    /**
     * Ödemeyi iptal et. Idempotency-Key gerekmez: iki kez iptal etmek, bir kez iptal etmekle aynı.
     *   requires_payment_method → canceled, 200
     *   requires_capture        → canceled, 200 + bankaya void (bloke kalkar)
     *   zaten canceled          → 200 (aynı cevap)
     *   processing / succeeded  → 409  (çekilmiş para iptal edilmez, iade edilir)
     *   yok / başka kafenin     → 404
     */
    async cancel(merchantId, id) {
      // Önce DENE (tek komut), sonra son durumu oku. Tersini yapsaydık (oku → JS'te kontrol → yaz)
      // okuma ile yazma arasında gelen bir confirm/capture'ı fark etmezdik.
      const result = await paymentIntentRepository.cancel(id, merchantId);

      if (result) {
        logger.info({ paymentIntentId: id, merchantId, result }, 'ödeme iptal edildi');
      }
      if (result === 'voided') {
        // Bankadaki blokeyi kaldır. Banka kapalıysa bank-sync sonra dener.
        await bankSync.syncNow(id);
      }

      const paymentIntent = await paymentIntentRepository.findForMerchant(id, merchantId);
      if (!paymentIntent) {
        throw new AppError(404, 'payment_intent_not_found', 'Ödeme bulunamadı');
      }

      // Şimdi iptal ettik ya da zaten iptal edilmişti → ikisi de başarı
      if (paymentIntent.status !== 'canceled') {
        throw new AppError(
          409,
          'payment_intent_unexpected_state',
          `Bu ödeme "${paymentIntent.status}" durumunda, iptal edilemez`,
        );
      }

      return toResponse(paymentIntent);
    },
  };
}

/**
 * Bankaya sor; cevap alınamazsa AYNI reference ile bir kez daha sor.
 * Bu güvenli: banka aynı reference'ı ikinci kez çekmez, ilk seferin sonucunu söyler.
 */
async function authorizeWithRetry(bankClient, request) {
  try {
    return await bankClient.authorize(request);
  } catch (err) {
    if (!(err instanceof BankResultUnknownError)) throw err;
  }

  try {
    return await bankClient.authorize(request);
  } catch (err) {
    // Dikkat: ikinci denemede banka kapalı çıksa bile İLK istek parayı çekmiş olabilir.
    // Yani "kesin çekmedi" diyemeyiz, sonuç hâlâ bilinmiyor.
    if (err instanceof BankUnavailableError) throw new BankResultUnknownError(err);
    throw err;
  }
}

/** Kart markası numaranın ilk hanesinden anlaşılır (basitleştirilmiş). */
function cardBrand(number) {
  if (number.startsWith('4')) return 'visa';
  if (number.startsWith('5')) return 'mastercard';
  return 'unknown';
}

/**
 * Veritabanı satırını API cevabına çevirir.
 * - amount BigInt → Number (JSON BigInt'i desteklemez)
 * - merchantId cevapta yok: kafe zaten kendisinin kim olduğunu biliyor
 */
function toResponse(paymentIntent) {
  const code = paymentIntent.lastPaymentErrorCode;

  return {
    id: paymentIntent.id,
    amount: Number(paymentIntent.amount),
    amountRefunded: Number(paymentIntent.amountRefunded), // yapılan + bekleyen iadeler
    currency: paymentIntent.currency,
    description: paymentIntent.description,
    status: paymentIntent.status,
    captureMethod: paymentIntent.captureMethod,
    // requires_capture ise: bu ana kadar capture edilmezse otomatik iptal edilir
    captureBefore: paymentIntent.captureBefore,
    // Son deneme reddedildiyse nedeni; yoksa null
    lastPaymentError: code ? { code, message: DECLINE_MESSAGES[code] ?? 'Ödeme reddedildi' } : null,
    createdAt: paymentIntent.createdAt,
  };
}
