# paymentsim — Mimari Kararlar

JavaScript (Node.js) ile yazılmış, mikroservis mimarisinde bir **ödeme kuruluşu (payment processor) simülasyonu**. Model olarak Stripe / iyzico örnek alınmıştır.

> Son güncelleme: 2026-12-21 · Durum: Faz 1 tamamlandı. Faz 2'de reconciliation ve capture / void / refund bitti; settlement ve tokenization sırada.

---

## 1. Projenin özeti

Bir merchant (satıcı / üye işyeri) sisteme kayıt olur ve bir API key alır. Müşterisi ödeme yaptığında merchant önce bir **PaymentIntent** (ödeme niyeti) oluşturur, sonra kart bilgisiyle bu niyeti **onaylar (confirm)**. Sistem sahte bankaya (bank-simulator) kartı sorar. Onay gelirse ödeme başarılı olur ve merchant'ın bakiyesi artar. Ret gelirse merchant başka bir kartla yeniden deneyebilir.

- **İş modeli:** Stripe tarzı. Müşterinin hesabı yok, kartla ödüyor. Cüzdan ileride ek bir ödeme yöntemi olarak eklenebilir.
- **Para birimi:** Sadece TL. Döviz yok.

---

## 2. Servisler

| Servis              | Görevi                                                                                                 | Faz       |
| ------------------- | ------------------------------------------------------------------------------------------------------ | --------- |
| **api-gateway**     | Dış dünyanın tek giriş noktası. API key doğrulama, rate limiting, istekleri ilgili servise yönlendirme | 1         |
| **payment-service** | PaymentIntent'ler, denemeler (attempt), ödeme durum makinesi                                           | 1         |
| **account-service** | Merchant'lar, API key'ler, merchant bakiyeleri                                                         | 1         |
| **bank-simulator**  | Kartı çıkaran bankanın taklidi: sahte kartlar, limitler, onay/ret                                      | 1 (basit) |
| **ledger-service**  | Çift taraflı muhasebe kayıtları                                                                        | 3         |
| **fraud-service**   | Sahtekârlık kontrolü                                                                                   | 2+        |

**Kural:** Her servisin kendi veritabanı vardır (_database-per-service_). Hiçbir servis başka bir servisin veritabanına doğrudan erişmez.

---

## 3. Faz planı

| Faz   | Kapsam                                                                                                                                                                                   |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | Gateway + payment + account + basit bank-simulator. Merchant kaydı, PaymentIntent (create / confirm / cancel), bakiye güncelleme. Kafka, outbox, idempotency, Redis (cache + rate limit) |
| **2** | Authorize / capture / void / refund, saga ve telafi işlemleri, settlement (pending → available, T+1), daha gerçekçi bank-simulator (timeout vb.), kart tokenization                      |
| **3** | Ledger servisi, taksit, abonelik                                                                                                                                                         |
| **4** | Observability (OpenTelemetry, Grafana), kapsamlı testler, tam docker-compose                                                                                                             |

İleride değerlendirilecek fikirler: cüzdan ile ödeme, webhook ile bildirim, Debezium (CDC), Schema Registry, fraud-service.

---

## 4. Faz 1 — Domain kararları

### 4.1 Merchant

- `POST /merchants` ile kayıt olunur. Cevapta bir **API key** döner.
- API key veritabanında **hash'lenerek** saklanır, düz metin olarak tutulmaz.
- Merchant bilgisi, API key ve bakiye **account-service**'te tutulur.

### 4.2 PaymentIntent (iki adımlı ödeme)

1. `POST /payment-intents` → "X TL'lik bir ödeme olacak"
2. `POST /payment-intents/:id/confirm` → kart bilgisiyle ödemeyi dene

**Durum makinesi:**

```
POST /payment-intents
        │
        ▼
REQUIRES_PAYMENT_METHOD ──cancel──> CANCELED <──cancel / 5 gün doldu──┐
        │ confirm                                                     │
        ▼                                                             │
    PROCESSING ──banka onayladı (manual)──> REQUIRES_CAPTURE ─────────┘
     │        │                                    │ capture
     │        └─ banka reddetti                    │
     │           → REQUIRES_PAYMENT_METHOD         │
     └──banka onayladı (automatic)──> SUCCEEDED <──┘
```

- Oluşturma: `{ amount, description?, captureMethod? }`. `amount` kuruş cinsinden tam sayı (en fazla 1.000.000,00 TL), `description` kafenin kendi notu (isteğe bağlı, en fazla 500 karakter).
- Durum değerleri API'de Stripe'taki gibi küçük harf: `requires_payment_method`, `processing`, `requires_capture`, `succeeded`, `canceled`.
- Bir kafe başka bir kafenin ödemesini isterse **404** `payment_intent_not_found` döner (403 değil): "var ama senin değil" bilgisi sızmasın. Sorgu her zaman `id` **ve** `merchantId` ile yapılır.
- `merchant_id` bir foreign key değildir; merchant tablosu başka servisin veritabanında. Kafenin varlığını gateway'deki API key kontrolü garanti eder.
- Ret durumunda aynı intent **başka bir kartla** yeniden denenebilir.
- Her deneme ayrı bir **attempt** kaydıdır (`payment_attempts`: durum, kart markası, son 4 hane, ret kodu, banka onay ID'si). Bir intent'in birden fazla attempt'i olabilir.

**Confirm:**

- İstek: `{ card: { number, expMonth, expYear, cvc } }` + `Idempotency-Key` başlığı (zorunlu).
- Sadece `requires_payment_method` durumundaki bir intent onaylanabilir. Diğer durumlarda **409** `payment_intent_unexpected_state`. Durum geçişi tek SQL komutuyla yapılır (`UPDATE ... WHERE status = 'requires_payment_method'`), aynı anda gelen iki confirm'den sadece biri geçer.
- Akış:
  1. Intent `processing` durumuna geçer ve `pending` bir attempt oluşturulur. Bu **bankaya sormadan önce kaydedilir.**
  2. Bankaya `reference = attempt ID` ile sorulur. Veritabanı transaction'ı bu sırada açık değildir.
  3. Sonuç (attempt + intent + idempotency cevabı) tek transaction'da yazılır.
- Sıralamanın sebebi: servis 2. adımda çökerse ödeme `processing` durumunda kalır ama **iki kez çekim olmaz.** Bankaya aynı attempt ID'siyle tekrar sorulursa banka ilk cevabı döner.
- Banka reddederse cevap **200**, intent `requires_payment_method` durumuna döner ve `lastPaymentError: { code, message }` dolar. Başarılı denemede `lastPaymentError` `null` olur.
- Banka hatalarında tek soru şudur: **"Banka parayı çekmiş olabilir mi?"**
  - **Kesin çekmedi** (bağlantı reddedildi `ECONNREFUSED`/`ENOTFOUND`, veya banka 5xx döndü): attempt `failed` / `bank_unavailable` olur, intent `requires_payment_method` durumuna döner ve cevap **502** `bank_unavailable`. Bu cevap idempotency'ye kaydedilmez, aynı key ile tekrar denenebilir.
  - **Bilinmiyor** (5 sn zaman aşımı, bağlantı yarıda koptu): bankaya **aynı reference ile** bir kez daha sorulur. Banka aynı reference'ı iki kez çekmediği için bu güvenlidir. Yine cevap alınamazsa intent **`processing` durumunda bırakılır** ve cevap **502** `bank_result_unknown`. Geri alınsaydı kafe yeni bir attempt'le (yeni reference'la) tekrar dener ve para iki kez çekilirdi. Takılı kalan ödemeleri reconciliation düzeltir: payment-service her 20 sn'de 40 sn'den eski `pending` denemeleri bankaya sorar (`POST /internal/authorizations/:reference`). Banka reference'ı hiç görmediyse "reddedildi" (`expired_attempt_time`) yazıp kapatır; geç kalan istek artık para çekemez. Ayrıntılar: README → Reconciliation.
- Idempotency parmak izine kartın **sadece son 4 hanesi ve son kullanma tarihi** girer. Tam kart numarası ve CVV hash'lenmiş olarak bile saklanmaz.

**Cancel:**

- `POST /payment-intents/:id/cancel`. Gövde ve Idempotency-Key yok, iki kez iptal etmek bir kez iptal etmekle aynı.
- `requires_payment_method` → `canceled`, **200**. Zaten `canceled` ise yine **200** ve aynı cevap.
- `requires_capture` → `canceled`, **200**. Bankadaki bloke de kaldırılır (void).
- `processing` veya `succeeded` → **409** `payment_intent_unexpected_state`. Çekilmiş para iptal edilmez, iade edilir (bkz. 4.6).
- Durum geçişi koşullu SQL komutuyla yapılır (`UPDATE ... WHERE status = ...`), son durum ondan sonra okunur. Aynı anda gelen cancel ve confirm'den (ya da cancel ve capture'dan) sadece biri kazanır.

### 4.3 Kart bilgisi

- `confirm` isteğinde kart numarası, son kullanma tarihi ve CVV düz olarak gelir (kartlar sahtedir).
- payment-service bu bilgiyi bank-simulator'a iletir.
- Veritabanına **sadece son 4 hane ve kart markası** yazılır. **CVV asla saklanmaz.**
- Tokenization Faz 2'de eklenecek (henüz yapılmadı).

### 4.5 bank-simulator

- Kartlar `bank_db`'de durur (`cards`). Limitli kartta her onaylanan çekim limiti **gerçekten düşürür**.
- Gelen her çekim isteği, onaylansa da reddedilse de `authorizations` tablosuna yazılır. İadeler `refunds` tablosundadır.
- Kart numarası, son kullanma tarihi **ve CVV** kontrol edilir.
- Ret bir hata değil, normal bir cevaptır: **200** `{ approved: false, declineCode }`. HTTP hata kodları (5xx) sadece gerçek arızalar için kullanılır.
- Dışarıya açık değildir: gateway'de yolu yoktur, sadece `x-internal-token` ile çağrılır.
- Test kartları seed script'i ile eklenir (`pnpm db:seed`). Tekrar çalıştırılınca limitler başa döner.
- Endpoint: `POST /internal/authorize` `{ reference, cardNumber, expMonth, expYear, cvc, amount, capture? }` → `{ authorizationId, approved, declineCode? }`. Bilinmeyen kart numarası → `incorrect_number`.
- **Race condition:** Limit "yetiyorsa düşür" diye **tek SQL komutuyla** düşürülür (`UPDATE ... WHERE available_limit >= amount`). Ek güvenlik ağı: `CHECK (available_limit >= 0)` (Prisma yazamadığı için migration'a elle eklendi).
- **Idempotency:** Her istek benzersiz bir `reference` taşır (payment-service'teki deneme ID'si). Aynı reference tekrar gelirse yeniden çekim yapılmaz, ilk cevap döner. Aynı reference farklı tutar/kartla gelirse **409** `reference_conflict`. Limit düşürme ve kayıt tek transaction'dadır; aynı reference'la eşzamanlı iki istekte unique kuralı ikincisini geri alır.

- **Bloke / çekim / iade:** `capture: false` ile onaylanan çekim `held` (bloke) olur; limit yine düşer. Sonrası:
  - `POST /internal/authorizations/:reference/capture` → `held` → `captured`
  - `POST /internal/authorizations/:reference/void` → `held` → `released`, kart limiti geri açılır
  - `POST /internal/authorizations/:reference/refunds` `{ refundId, amount }` → limit iade kadar geri açılır. Çekilmemiş ya da tutarı aşan iade kesin reddedilir: **200** `{ approved: false, declineCode }` (`not_captured`, `amount_exceeds_captured`)
  - Üçü de tekrar gönderilmeye güvenlidir: aynı iş iki kez yapılmaz, aynı cevap döner.

### 4.4 Merchant bakiyesi

- Para **çekilince** tutar hemen **available** (kullanılabilir) bakiyeye eklenir. Bloke (`requires_capture`) ve void bakiyeyi değiştirmez.
- İade bakiyeyi düşürür ve bakiye **eksiye inebilir**: iade kafenin bakiyesine bakılarak reddedilmez, eksi bakiye kafenin borcudur.
- Tabloda baştan `pending` ve `available` diye iki alan bulunur. Settlement (T+1) Faz 2'de devreye girer.

### 4.6 Capture, void, refund (Faz 2)

**Otel modeli:** authorize = bloke, capture = çek, void = blokeyi kaldır, refund = çekilmişi geri ver.

- **`captureMethod`:** `automatic` (varsayılan, onayda para hemen çekilir) veya `manual` (onayda sadece bloke, `requires_capture`).
- **Capture:** `POST /payment-intents/:id/capture`. Gövde ve Idempotency-Key yok, cancel gibi doğası gereği idempotent. `requires_capture` → `succeeded` ve `PaymentSucceeded` mektubu tek transaction'da yazılır. Kısmi capture yok.
- **Süre:** Bloke **5 gün** içinde çekilmezse otomatik void edilir (`workers/capture-expirer.js`, 20 dakikada bir bakar). Otomatik çekim seçilmedi: müşteri ürünü hiç almamış olabilir.
- **Önce bizim veritabanı, sonra banka:** capture / cancel yarışının kazananını koşullu `UPDATE` seçer, bankaya sadece kazananın işi gider. Kararla birlikte `pending_bank_action` işareti konur; banka kapalıysa işaret kalır ve `workers/bank-sync.js` 30 saniyede bir tekrar gönderir. İstek sırasında banka bir kez hemen denenir, ama kafenin cevabı bankanın sonucuna bağlı değildir.

**Refund:** `POST /refunds` `{ paymentIntentId, amount? }` + `Idempotency-Key` (zorunlu), `GET /refunds/:id`.

- Kısmi iade var. `amount` yazılmazsa kalanın tamamı iade edilir. Ödeme `succeeded` kalır, `amountRefunded` artar.
- Sadece `succeeded` ödeme iade edilir; değilse **409** `payment_intent_unexpected_state`. Kalan tutarı aşarsa **409** `refund_amount_exceeds_remaining`.
- Akış:
  1. Pay ayrılır (`UPDATE ... SET amount_refunded = amount_refunded + X WHERE status = 'succeeded' AND amount_refunded + X <= amount`) ve `pending` iade kaydı oluşturulur. Bankaya gitmeden **önce**, tek transaction'da.
  2. Bankaya `refundId` = iade ID'si (`ref_...`) ile gönderilir. Banka aynı ID'yi iki kez iade etmez.
  3. Sonuç tek transaction'da yazılır:
     - yapıldı → iade `succeeded` + `PaymentRefunded` mektubu
     - kesin ret → iade `failed` + ayrılan pay geri bırakılır (**telafi**)
     - cevap yok → `pending` kalır, `workers/refund-sender.js` 30 saniyede bir tekrar dener
- Sonuç `WHERE status = 'pending'` ile yazılır. İstek ve işçi aynı iadeyi aynı anda sonuçlandırırsa tek mektup yazılır.
- Capture'ı bankaya henüz iletilmemiş ödemenin iadesi bekler. Banka o parayı hâlâ bloke sandığı için iadeyi kalıcı olarak reddederdi.
- **Güvenlik ağı:** `CHECK (amount_refunded >= 0 AND amount_refunded <= amount)`, hem `payment_db` hem `bank_db`'de.

---

## 5. İletişim

### 5.1 Senkron (REST)

| Kimden          | Kime            | Ne için                                                                      |
| --------------- | --------------- | ---------------------------------------------------------------------------- |
| merchant        | api-gateway     | Tüm dış istekler (API key ile)                                               |
| api-gateway     | account-service | API key'in hangi merchant'a ait olduğunu sormak (sonuç Redis'te cache'lenir) |
| api-gateway     | payment-service | PaymentIntent istekleri                                                      |
| payment-service | bank-simulator  | Kart sorgusu. Sonuç merchant'a aynı istekte döner                            |
| payment-service | bank-simulator  | Capture, void, iade. Banka kapalıysa arka planda tekrar denenir              |

**Gateway kuralları:**

- Dış adresler `/v1` önekiyle başlar (`POST /v1/merchants`). Gateway öneki silip servise iletir (`POST /merchants`). Versiyonlama gateway'in işidir; servisler `/v1`'i bilmez.
- Sadece gateway'in yönlendirme tablosunda tanımlı yollar dışarıya açıktır. Servislerin `/internal/...` uçları tabloda yer almaz.
- Yönlendirme `http-proxy-middleware` ile yapılır. Gateway istek gövdesini okumaz, olduğu gibi akıtır.
- Kafeden gelen `x-merchant-id` ve `x-internal-token` header'ları gateway'de **silinir**; bu header'ları sadece gateway ekleyebilir.
- `/internal/...` uçları ortak bir `INTERNAL_TOKEN` ile korunur (`x-internal-token` header'ı; yanlışsa 403).
- Arkadaki servis kapalıysa gateway **502** `service_unavailable` döner.
- **API key:** Kafe `Authorization: Bearer sk_test_...` gönderir. Gateway key'i account-service'e sorar (`/internal/api-keys/verify`). Doğrulanırsa isteğe `x-internal-token` ve `x-merchant-id` ekleyip servise iletir. Servisler bu kimliğe sadece token doğruysa güvenir (`requireGatewayIdentity`).
- **API key cache:** "key → merchantId" cevabı Redis'te **30 saniye** tutulur (`API_KEY_CACHE_TTL_SECONDS`). Redis'e key'in kendisi değil hash'i yazılır. İptal edilen bir key en fazla bu süre kadar daha çalışabilir. Redis çökerse gateway çalışmaya devam eder, her istekte account-service'e sorar.
- **Rate limit:** Sabit pencere (fixed window): Redis'te dakika başına bir sayaç (`INCR` + `EXPIRE`). API key'li istekler kafe başına (varsayılan 100/dk), kayıt endpoint'i IP başına (varsayılan 10/dk). Aşılırsa **429** `rate_limit_exceeded` + `Retry-After` header'ı.
- **Redis'e bağımlılık:** Redis zorunlu değil. Gateway Redis olmadan da açılır ve çalışır; o süre boyunca cache ve rate limit devre dışıdır (fail open). Redis gelince kendiliğinden devreye girer. Kimlik doğrulama ise asla atlanmaz: account-service'e ulaşılamazsa istek reddedilir (502).

### 5.2 Asenkron (Kafka / Redpanda)

- **Topic yapısı:** her servisin kendi event kutusu vardır. Örnek: `payment.events`.
- **Mesaj key'i:** `paymentIntentId`. Aynı ödemenin mesajları aynı partition'a düşer, böylece sıraları korunur.
- **Faz 1 akışı:** payment-service `PaymentSucceeded` event'ini yayınlar. account-service bunu dinler ve merchant bakiyesini artırır.
- **Faz 2 (iade):** payment-service `PaymentRefunded` event'ini yayınlar (`refundId`, iade edilen tutar). account-service merchant bakiyesini düşürür.
- **Format:** JSON. Event şemaları `packages/events` ortak paketinde tanımlanır ve **Zod** ile çalışma anında doğrulanır.

### 5.3 Güvenilirlik desenleri

- **Transactional Outbox:** Event'ler Kafka'ya doğrudan gönderilmez. İş verisiyle **aynı transaction** içinde `outbox_events` tablosuna yazılır (`id` = eventId, `topic`, `key` = paymentIntentId, `payload` = zarfın tamamı, `published_at` = null → henüz gönderilmedi). `PaymentSucceeded` mektubu ödemenin, `PaymentRefunded` mektubu iadenin `succeeded` olduğu transaction'da yazılır. Ret, bloke ve iptal mektup üretmez. Mektupta sadece sözleşmedeki alanlar bulunur (kafenin `description`'ı gibi bilgiler başka servise gitmez).
- **Outbox relay:** Servis içindeki bir **polling** döngüsü, gönderilmemiş kayıtları periyodik olarak okur ve Kafka'ya basar (`src/workers/outbox-relay.js`, kütüphane `@confluentinc/kafka-javascript`).
  - Her saniye en eski 100 mektubu okur (`published_at IS NULL ORDER BY created_at`). Paket doluysa beklemeden devam eder. Turlar üst üste binmez (`setInterval` değil, tur bitince `setTimeout`).
  - `published_at`, ancak Kafka mesajları kaydettikten **sonra** yazılır. Gönderilmiş mektuplar silinmez.
  - **En az bir kez teslimat:** Kafka "aldım" dedikten sonra, damga vurulmadan önce servis çökerse mektup tekrar gönderilir. Tekrarı alıcı ayıklar (aşağıda consumer idempotency). "Tam bir kez" için Kafka transaction'ları gerekir; karmaşıklığı nedeniyle seçilmedi.
  - Topic'leri relay açılırken kendisi oluşturur (yoksa): `payment.events`, 3 partition.
  - **Kafka'ya bağımlılık:** Kafka kapalıysa ödeme API'si çalışmaya devam eder. Mektuplar kutuda birikir, relay 5 saniyede bir tekrar dener, Kafka gelince hepsini gönderir. Kapanışta (graceful shutdown) önce relay durur, sonra veritabanı bağlantısı kapanır.
  - Birden fazla payment-service kopyası çalışırsa aynı mektubu iki kopya da gönderebilir. En az bir kez teslimat zaten bunu kabul ettiği için sorun değildir.
- **Consumer idempotency:** İşlenen mesaj ID'leri bir `processed_messages` (inbox) tablosunda tutulur. Tekrar gelen mesaj atlanır.
  - account-service consumer'ı (`src/workers/payment-events.consumer.js`, group `account-service`, ilk açılışta topic'in başından okur) her mektup için **tek transaction'da** inbox kaydını yazar ve bakiyeyi değiştirir (ödeme → artır, iade → düşür). Aynı `eventId` ikinci kez gelirse inbox P2002 verir → `duplicate`, hiçbir şey değişmez.
  - Kafka'ya "işledim" bilgisi (offset) ancak işlem başarıyla bitince kaydedilir. Arada çökerse mektup tekrar gelir ve inbox onu ayıklar.
  - **Bozuk mektup kutusu (dead-letter):** JSON olmayan, Zod şemasına uymayan ya da kafesi (bakiye satırı) bulunamayan mektuplar `payment.events.dlq` topic'ine atılır (nedeni `reason` header'ında). Diğer mektuplar beklemez. Kafe bulunamazsa transaction geri alınır, inbox'a kayıt düşmez; böylece mektup düzeltildikten sonra tekrar işlenebilir.
  - **Geçici hatalar** (veritabanı kapalı vs.): 5 saniye beklenir, aynı mektup tekrar denenir. Mektup asla atlanmaz.
  - Kafka kapalıysa account-service API'si çalışmaya devam eder, consumer bağlanana kadar 5 saniyede bir tekrar dener.
- **API idempotency:** `Idempotency-Key` header'ı kullanılır. Kayıtlar **Postgres'te**, iş verisiyle aynı transaction içinde tutulur (Redis'te değil).
- **Bakiye güncelleme:** Race condition'a karşı atomik artırma (`increment`) kullanılır. Gerekirse `SELECT ... FOR UPDATE` ile satır kilitlenir.

---

## 6. Teknoloji

| Konu                            | Seçim                                        | Not                                                                                     |
| ------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------- |
| Dil                             | **JavaScript** (ESM, Node 24)                | Başta TypeScript seçildi; öğrenme yükü nedeniyle JS'e geçildi. Veri kontrolü Zod ile    |
| Framework                       | **Express 5**                                | NestJS'ten vazgeçildi. async hataları otomatik olarak error middleware'e gider          |
| Katmanlar                       | `routes → controller → service → repository` | Her katmanın tek görevi var; repository Prisma ile konuşur                              |
| Doğrulama                       | **Zod**                                      | Hem HTTP istekleri hem Kafka event'leri için                                            |
| Bağımlılık bağlama              | Elle, servis başına bir `container.js`       | Ek kütüphane kullanılmaz                                                                |
| Geliştirme ortamında çalıştırma | **nodemon**                                  | `node --watch` Windows'ta dosya sadece okununca da yeniden başlatıyordu                 |
| Paket yöneticisi                | **pnpm** (`npm i -g pnpm` ile kurulur)       |                                                                                         |
| Kod kalitesi                    | **ESLint + Prettier**                        |                                                                                         |
| Versiyon kontrolü               | **Git + GitHub**                             | Her push'ta GitHub Actions: lint, format, testler                                       |
| Repo yapısı                     | **Monorepo + pnpm workspaces**               | `services/*`, `packages/*`                                                              |
| Veritabanı                      | **PostgreSQL**                               |                                                                                         |
| ORM                             | **Prisma**                                   | Her servisin kendi `schema.prisma` dosyası olur. Outbox için interactive `$transaction` |
| Mesajlaşma                      | **Redpanda**                                 | Kafka ile birebir uyumlu, lokalde daha hafif. Redpanda Console ile mesajlar izlenebilir |
| Cache                           | **Redis**                                    | API key cache + rate limiting (gateway)                                                 |

### Klasör yapısı (taslak)

```
paymentsim/
├── services/
│   ├── api-gateway/
│   ├── payment-service/
│   ├── account-service/
│   └── bank-simulator/
├── packages/
│   ├── events/            ← ortak event şemaları (Zod)
│   ├── logger/            ← ortak pino logger
│   ├── http/              ← ortak hata yönetimi, istek logu, iç servis koruması
│   └── kafka/             ← ortak Kafka bağlantısı, log yönlendirme, topic açma (sadece altyapı)
├── docker-compose.yml
├── pnpm-workspace.yaml
└── ARCHITECTURE.md
```

---

## 7. Altyapı (geliştirme ortamı)

- **Docker'da çalışanlar:** PostgreSQL, Redpanda (+ Console), Redis
- **Postgres:** tek bir container, içinde servis başına ayrı veritabanı: `payment_db`, `account_db`, `bank_db`
  - Her veritabanının **kendi kullanıcısı** var (`payment_user` vb.). Bir kullanıcı sadece kendi veritabanına bağlanabilir; bu kural Postgres seviyesinde uygulanır.
  - Bilgisayardan erişim portu **5433**, çünkü 5432 yerel bir PostgreSQL kurulumu tarafından kullanılıyor.
- **Servisler:** bilgisayarda `pnpm dev` ile çalışır (hot reload)
- **Test arayüzü (playground):** `http://localhost:3000/playground`. Tek HTML dosyası (`services/api-gateway/playground/index.html`), build yok. Gateway sadece geliştirmede sunar, production'da yol yoktur (404). Sayfa yalnızca gateway'in herkese açık API'sini kullanır: kafe kaydı, ödeme oluştur/onayla/iptal, bakiye (2 sn'de bir), istek günlüğü ve "aynı Idempotency-Key ile tekrar gönder". Kart numarası ekranda maskelenir, tarayıcıda saklanmaz.
- **Her şey Docker'da (profil `app`):** `docker compose --profile app up -d --build` altyapıyı, 4 servisi ve migration'ları tek komutla açar. Varsayılan `docker compose up -d` ise bugünkü gibi sadece altyapıyı açar (geliştirmede servisler `pnpm dev` ile çalışır). İkisi aynı anda çalıştırılmaz, çünkü ikisi de 3000 portunu ister.
  - **Tek Dockerfile** (repo kökünde), hangi servis olacağını `SERVICE` build argümanı seçer. Monorepo olduğu için build kökten yapılır: kök ayarlar + `packages/*` + sadece o servis kopyalanır, `pnpm install --filter "@paymentsim/<servis>..."` ile servis ve ortak paketleri kurulur. Taban `node:24-slim` (Kafka kütüphanesinin derlenmiş dosyası glibc istediği için Alpine değil). Container root olmayan `node` kullanıcısıyla, `NODE_ENV=production` ile çalışır (playground kapalı, loglar JSON).
  - `.env` dosyaları imaja girmez (`.dockerignore`). Ayarlar container'a compose'daki `environment` ile verilir. Şifreler kök `.env`'den okunur.
  - **Migration'lar:** her veritabanlı servisten önce aynı imajdan kısa ömürlü bir `*-migrate` container'ı `prisma migrate deploy` çalıştırır (bank'ta ayrıca test kartı seed'i). Servis, migrate başarıyla bitmeden açılmaz (`service_completed_successfully`). Migrate container'ları imajı build etmez ve `pull_policy: never` kullanır: imaj Docker Hub'dan asla indirilmez.
  - Container içinde servisler birbirine **servis adıyla** ulaşır (`postgres:5432`, `redpanda:9092`, `account-service:3001`). Dışarıya sadece gateway (3000) açıktır. Diğer servislerin `ports` satırı yoktur.
  - Açılış sırası `depends_on` + `healthcheck` ile sağlanır. İmajlarda curl olmadığı için healthcheck Node'un `fetch`'i ile `/health`'e sorar.
- **Docker proje adı** `paymentsim`. Aynı bilgisayarda bu adı başka bir compose projesi kullanmamalı: aynı adlı projelerin container'ları birbirine karışır, `down --remove-orphans` öbür projeninkileri silebilir.

---

## 8. Detay kararları (Faz 1)

1. **Tutarlar:** Kuruş cinsinden tam sayı (integer). Örnek: `5000` = 50,00 TL. Ondalıklı sayı kullanılmaz.
2. **bank-simulator test kartları:**

   | Kart numarası         | Senaryo                   | Sonuç / hata kodu    |
   | --------------------- | ------------------------- | -------------------- |
   | `4242 4242 4242 4242` | Her zaman onaylanan kart  | `SUCCEEDED`          |
   | `4000 0000 0000 0002` | Her zaman reddedilen kart | `card_declined`      |
   | `4000 0000 0000 9995` | 100 TL limitli kart       | `insufficient_funds` |
   | `4000 0000 0000 0069` | Süresi dolmuş (12/2024)   | `expired_card`       |
   | herhangi biri         | Yanlış CVV                | `incorrect_cvc`      |

   Bütün kartlarda son kullanma 12/2030 (süresi dolmuş hariç), CVV `123`. Timeout senaryosu Faz 2'de eklenecek.

3. **Idempotency-Key:** `POST /payment-intents`, `POST /payment-intents/:id/confirm` ve `POST /refunds` isteklerinde zorunlu. Cancel ve capture zaten doğası gereği idempotent.
   - Etiket **kafeye özel**: birincil anahtar `(merchant_id, key)`. Farklı kafelerin aynı isimli etiketleri birbirini görmez.
   - Aynı etiket + aynı istek → iş tekrar yapılmaz, saklanan cevap **birebir** döner (`Idempotent-Replayed: true` header'ı ile). İstisna iade: aynı iadenin **güncel** hâli döner, çünkü ilk cevap `pending` iken iade sonradan tamamlanmış olabilir.
   - Aynı etiket + farklı istek (gövde veya endpoint) → **422** `idempotency_key_reused`.
   - Etiketler **24 saat** geçerli; sonra aynı etiket yeni istek sayılır.
   - Etiket kontrolü, asıl iş ve cevabın kaydı tek transaction'da. Aynı etiketle eşzamanlı isteklerde birincil anahtar çakışması (P2002) kaybedeni geri alır; kaybeden kazananın cevabını döner.
   - Cevap `json` tipinde saklanır (`jsonb` alan sırasını değiştirdiği için).
4. **Rate limit:** `.env` üzerinden ayarlanabilir. Varsayılan değer merchant başına dakikada 100 istek. Sayaçlar Redis'te tutulur.
5. **API key formatı:** Önekli, örneğin `sk_test_<rastgele>`. Veritabanında hash'lenmiş hali saklanır.
