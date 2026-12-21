import { intentAfterBankAnswer } from '../lib/capture.js';

/**
 * REPOSITORY: payment_intents ve payment_attempts tablolarıyla konuşan tek yer.
 *
 * `db = prisma` parametresi: normalde fonksiyon prisma ile çalışır. Ama bir transaction'ın
 * İÇİNDEN çağrılırsa transaction nesnesini (tx) alır — böylece sorgu o transaction'a dahil olur.
 *   create(data)       → kendi başına
 *   create(data, tx)   → transaction'ın parçası (geri alınırsa bu da geri alınır)
 */
export function createPaymentIntentRepository(prisma) {
  return {
    async create(paymentIntent, db = prisma) {
      return db.paymentIntent.create({ data: paymentIntent });
    },

    /**
     * Ödemeyi ID'siyle bulur — ama SADECE bu kafeye aitse.
     *
     * İki koşul birlikte aranıyor: id VE merchantId.
     * Başka kafenin ödemesi istenirse sonuç, hiç olmayan bir ödemeyle AYNI: null.
     * Böylece "bu ödeme var ama senin değil" bilgisi hiçbir yerde ortaya çıkmıyor.
     */
    async findForMerchant(id, merchantId, db = prisma) {
      return db.paymentIntent.findFirst({ where: { id, merchantId } });
    },

    /**
     * Confirm'ün 1. adımı: ödemeyi "processing"e geçir VE attempt kaydını oluştur.
     * Ödeme "requires_payment_method" durumunda değilse hiçbir şey yapmaz, null döner.
     *
     * Durum geçişi TEK komutla (bankadaki limit düşürmenin aynısı):
     *   UPDATE payment_intents SET status = 'processing'
     *   WHERE id = ? AND merchant_id = ? AND status = 'requires_payment_method'
     * Aynı ödemeye aynı anda iki confirm gelirse sadece BİRİ geçebilir; diğeri 0 satır görür.
     */
    async startAttempt({ paymentIntentId, merchantId, attempt }) {
      return prisma.$transaction(async (tx) => {
        const { count } = await tx.paymentIntent.updateMany({
          where: { id: paymentIntentId, merchantId, status: 'requires_payment_method' },
          data: { status: 'processing' },
        });
        if (count === 0) return null;

        return tx.paymentAttempt.create({ data: { ...attempt, paymentIntentId } });
      });
    },

    /**
     * Confirm'ün son adımı: bankanın cevabını attempt'e ve ödemeye yaz.
     *   onay → attempt "succeeded", ödeme "succeeded" (manual'de "requires_capture")
     *   ret  → attempt "failed",    ödeme tekrar "requires_payment_method" (başka kartla denenebilir)
     * Güncellenmiş ödemeyi döner.
     */
    async finishAttempt(
      { paymentIntentId, attemptId, approved, declineCode, bankAuthorizationId, captureMethod },
      db = prisma,
    ) {
      await db.paymentAttempt.update({
        where: { id: attemptId },
        data: {
          status: approved ? 'succeeded' : 'failed',
          declineCode: approved ? null : declineCode,
          bankAuthorizationId: bankAuthorizationId ?? null,
        },
      });

      return db.paymentIntent.update({
        where: { id: paymentIntentId },
        data: intentAfterBankAnswer({ approved, declineCode, captureMethod }),
      });
    },

    /**
     * RECONCILIATION: takılı denemeler — hâlâ "pending" VE `olderThan`'dan önce oluşturulmuş.
     * Yeni denemelere dokunmuyoruz: onların bankadan cevabı belki birazdan gelecek.
     * Ödemenin tutarı da lazım (bankaya soru sorarken gönderiyoruz) → include.
     */
    async findStuckAttempts({ olderThan, limit }) {
      return prisma.paymentAttempt.findMany({
        where: { status: 'pending', createdAt: { lt: olderThan } },
        include: { paymentIntent: true },
        orderBy: { createdAt: 'asc' },
        take: limit,
      });
    },

    /**
     * RECONCILIATION: bankanın cevabını yazar — ama SADECE deneme hâlâ "pending" ise.
     *
     *   UPDATE payment_attempts SET status = ... WHERE id = ? AND status = 'pending'
     *
     * Bakma ve güncelleme TEK komutta. Aynı denemeyi aynı anda iki reconciliation düzeltmeye
     * çalışırsa (payment-service'ten 2 kopya çalışıyorsa) sadece biri 1 satır değiştirir;
     * diğeri 0 görür → null döner → mektup YAZMAZ (yoksa kafenin bakiyesi iki kez artardı).
     *
     * Kazanırsa güncellenmiş ödemeyi döner. HER ZAMAN bir transaction'ın içinden (tx) çağrılır.
     */
    async finishPendingAttempt(
      { paymentIntentId, attemptId, approved, declineCode, bankAuthorizationId, captureMethod },
      db,
    ) {
      const { count } = await db.paymentAttempt.updateMany({
        where: { id: attemptId, status: 'pending' },
        data: {
          status: approved ? 'succeeded' : 'failed',
          declineCode: approved ? null : declineCode,
          bankAuthorizationId: bankAuthorizationId ?? null,
        },
      });
      if (count === 0) return null; // başkası bizden önce düzeltmiş

      return db.paymentIntent.update({
        where: { id: paymentIntentId },
        data: intentAfterBankAnswer({ approved, declineCode, captureMethod }),
      });
    },

    /**
     * Ödemeyi iptal eder. İki durumda mümkün:
     *   requires_payment_method → canceled                  (bankada bir şey yok)
     *   requires_capture        → canceled + bankaya "void" (bankadaki blokeyi kaldır)
     *
     * Her biri TEK komut (koşullu UPDATE): aynı anda gelen bir confirm/capture ödemenin
     * durumunu değiştirdiyse UPDATE 0 satır görür, iptal EDİLEMEZ.
     * Döner: 'canceled' | 'voided' | null (durum uymadı, ödeme yok ya da başka kafenin)
     */
    async cancel(id, merchantId) {
      const notPaid = await prisma.paymentIntent.updateMany({
        where: { id, merchantId, status: 'requires_payment_method' },
        data: { status: 'canceled' },
      });
      if (notPaid.count > 0) return 'canceled';

      const held = await prisma.paymentIntent.updateMany({
        where: { id, merchantId, status: 'requires_capture' },
        data: { status: 'canceled', captureBefore: null, pendingBankAction: 'void' },
      });
      return held.count > 0 ? 'voided' : null;
    },

    /**
     * CAPTURE: bloke edilen parayı çek — SADECE hâlâ requires_capture ise (koşullu UPDATE).
     * Aynı anda cancel gelirse ikisinden sadece biri satırı değiştirir.
     * Kazanırsa güncellenmiş ödemeyi döner, kaybederse null. Transaction içinden (tx) çağrılır:
     * "ödeme başarılı" mektubu da aynı pakette yazılacak.
     */
    async capture(id, merchantId, db) {
      const { count } = await db.paymentIntent.updateMany({
        where: { id, merchantId, status: 'requires_capture' },
        data: { status: 'succeeded', captureBefore: null, pendingBankAction: 'capture' },
      });
      if (count === 0) return null;

      return db.paymentIntent.findUnique({ where: { id } });
    },

    /** Süresi dolmuş blokeler: requires_capture VE captureBefore geçmiş. */
    async findExpiredHolds({ now, limit }) {
      return prisma.paymentIntent.findMany({
        where: { status: 'requires_capture', captureBefore: { lt: now } },
        orderBy: { captureBefore: 'asc' },
        take: limit,
      });
    },

    /**
     * Süresi dolan blokeyi iptal et (+ bankaya void). Koşullu: kafe TAM o anda capture
     * ettiyse durum artık requires_capture değildir → 0 satır → false.
     */
    async expireHold(id, now) {
      const { count } = await prisma.paymentIntent.updateMany({
        where: { id, status: 'requires_capture', captureBefore: { lt: now } },
        data: { status: 'canceled', captureBefore: null, pendingBankAction: 'void' },
      });
      return count > 0;
    },

    /**
     * Bankaya iletilmeyi bekleyen işler. Bankaya giderken onaylanan denemenin ID'si
     * (reference) lazım → onaylanan deneme de gelsin.
     */
    async findPendingBankActions({ limit }) {
      return prisma.paymentIntent.findMany({
        where: { pendingBankAction: { not: null } },
        include: { attempts: { where: { status: 'succeeded' } } },
        orderBy: { updatedAt: 'asc' },
        take: limit,
      });
    },

    async findWithApprovedAttempt(id) {
      return prisma.paymentIntent.findUnique({
        where: { id },
        include: { attempts: { where: { status: 'succeeded' } } },
      });
    },

    /** Banka işi yaptı → işareti kaldır (sadece hâlâ AYNI iş bekliyorsa). */
    async clearBankAction(id, action) {
      await prisma.paymentIntent.updateMany({
        where: { id, pendingBankAction: action },
        data: { pendingBankAction: null },
      });
    },
  };
}
