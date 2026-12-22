/**
 * Arka plan işçilerinin ortak döngüsü: "her X ms'de bir şu işi yap".
 * (payment-service'tekinin kopyası; burada settlement işçisi kullanıyor)
 *
 * setInterval DEĞİL setTimeout: bir tur uzun sürerse sonraki onun üstüne binmesin.
 * Tur bitince bir sonrakinin saati kurulur.
 */
export function createPeriodicTask({ run, intervalMs, logger }) {
  let running = false;
  let timer = null;
  let currentRound = null;

  async function round() {
    try {
      await run();
    } catch (err) {
      // Veritabanı kapalı vb. Hiçbir şey kaybolmadı (iş hep veritabanında), sonraki turda tekrar.
      logger.error({ err: err.message }, 'tur başarısız, tekrar denenecek');
    }
    if (running) timer = setTimeout(startRound, intervalMs);
  }

  function startRound() {
    currentRound = round();
  }

  return {
    start() {
      running = true;
      startRound();
    },

    // Graceful shutdown: yeni tur başlatma, çalışan turun bitmesini bekle
    async stop() {
      running = false;
      clearTimeout(timer);
      await currentRound;
    },
  };
}
