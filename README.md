# paysim

[![CI](https://github.com/FatihEmre44/paysim/actions/workflows/ci.yml/badge.svg)](https://github.com/FatihEmre44/paysim/actions/workflows/ci.yml)

Stripe / iyzico tarzı bir **ödeme kuruluşu simülasyonu**. Node.js ile yazılmış mikroservislerden oluşuyor.

Bir kafe (merchant) kayıt olur ve bir API key alır. Müşterisi kartla ödediğinde kafe önce bir **ödeme niyeti** (PaymentIntent) oluşturur, sonra kart bilgisiyle bu niyeti **onaylar**. Sistem sahte bir bankaya kartı sorar. Banka onaylarsa ödeme başarılı olur ve kafenin bakiyesi artar. Kafe isterse parayı önce sadece **bloke edip** sonra çekebilir, çekilmiş parayı da kısmen ya da tamamen **iade** edebilir.

Projenin asıl konusu gerçek ödeme sistemlerinin çözmek zorunda olduğu sorunlar:

- **Para asla iki kez çekilmez.** Kafe isteği iki kez gönderse, iki istek aynı anda gelse ya da bankanın cevabı yolda kaybolsa bile.
- **Para asla kaybolmaz.** Servisler arası mesajlaşma (Kafka) çökse bile kafenin bakiyesi eninde sonunda doğru olur.

---

## İçindekiler

- [Mimari](#mimari)
- [Servisler](#servisler)
- [Bir ödemenin yolculuğu](#bir-ödemenin-yolculuğu)
- [Ödeme durumları](#ödeme-durumları)
- [Bloke, çekim, iptal, iade](#bloke-çekim-iptal-iade)
- [Reconciliation: takılı ödemeleri düzeltmek](#reconciliation-takılı-ödemeleri-düzeltmek)
- [Güvenilirlik: para nasıl kaybolmuyor, nasıl iki kez çekilmiyor?](#güvenilirlik-para-nasıl-kaybolmuyor-nasıl-iki-kez-çekilmiyor)
- [Çalıştırma](#çalıştırma)
- [API örnekleri](#api-örnekleri)
- [Testler](#testler)
- [Teknolojiler](#teknolojiler)
- [Yol haritası](#yol-haritası)

---

## Mimari

```mermaid
flowchart LR
    kafe(["🏪 Kafe<br/>(API key ile)"])

    gw["api-gateway<br/>:3000"]

    subgraph ic ["İç ağ (dışarıya kapalı)"]
        acc["account-service<br/>:3001"]
        pay["payment-service<br/>:3002"]
        bank["bank-simulator<br/>:3003"]
    end

    redis[("Redis<br/>API key cache<br/>rate limit")]
    kafka{{"Kafka (Redpanda)<br/>topic: payment.events"}}

    accdb[("account_db")]
    paydb[("payment_db")]
    bankdb[("bank_db")]

    kafe -->|"HTTPS /v1/..."| gw
    gw -->|"API key doğru mu?"| acc
    gw -.-> redis
    gw -->|"ödeme istekleri"| pay
    pay -->|"kartı sor / çek /<br/>bırak / iade et"| bank

    pay -->|"PaymentSucceeded<br/>PaymentRefunded<br/>(outbox → relay)"| kafka
    kafka -->|"bakiyeyi artır / düşür<br/>(consumer)"| acc

    acc --- accdb
    pay --- paydb
    bank --- bankdb
```

- **Düz oklar** senkron HTTP istekleri: cevap aynı istekte döner.
- **Kafka** asenkron: payment-service mektubu bırakır, account-service kendi hızında okur. İki servis birbirini beklemez.
- **Her servisin kendi veritabanı var** (_database-per-service_). Hiçbir servis başka bir servisin veritabanına bağlanamaz. Bu kural Postgres kullanıcı yetkileriyle de zorunlu tutuluyor.
- Dışarıya sadece **gateway** açık. Servislerin `/internal/...` uçları gizli bir `INTERNAL_TOKEN` ile korunuyor.

---

## Servisler

| Servis              | Port | Görevi                                                                                                                     | Veritabanı   |
| ------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------- | ------------ |
| **api-gateway**     | 3000 | Tek giriş kapısı. API key doğrulama (Redis'te 30 sn cache), rate limit, istekleri doğru servise yönlendirme                | — (Redis)    |
| **account-service** | 3001 | Kafeler, API key'ler (hash'lenmiş), bakiyeler. Kafka'dan ödeme ve iade mektuplarını okuyup bakiyeyi değiştirir             | `account_db` |
| **payment-service** | 3002 | Ödeme niyetleri, denemeler (attempt), durum makinesi, capture / void / iade, idempotency, outbox + relay, reconciliation   | `payment_db` |
| **bank-simulator**  | 3003 | Kartı çıkaran bankanın taklidi: test kartları, limitler, onay / ret, bloke, iade. Aynı `reference` ile iki kez para çekmez | `bank_db`    |

Ortak paketler (`packages/`):

| Paket    | Ne işe yarar                                                                       |
| -------- | ---------------------------------------------------------------------------------- |
| `events` | Servisler arası mektupların sözleşmesi (Zod şemaları). İki taraf aynı dili konuşur |
| `kafka`  | Kafka bağlantısı, topic açma, log yönlendirme                                      |
| `http`   | Ortak hata formatı `{ error: { code, message } }`, istek logu, iç servis koruması  |
| `logger` | Ortak pino logger. Kart numarası gibi alanları loglarda gizler                     |

### Servisler arası ilişkiler

| Kimden          | Kime            | Nasıl        | Ne için                                                                            |
| --------------- | --------------- | ------------ | ---------------------------------------------------------------------------------- |
| kafe            | api-gateway     | HTTP         | Bütün dış istekler (`Authorization: Bearer sk_test_...`)                           |
| api-gateway     | account-service | HTTP (iç)    | "Bu API key hangi kafenin?" (`/internal/api-keys/verify`)                          |
| api-gateway     | payment-service | HTTP (proxy) | Ödeme istekleri. Gateway isteğe doğrulanmış `x-merchant-id` ekler                  |
| payment-service | bank-simulator  | HTTP (iç)    | "Bu karttan şu kadar çekebilir miyim?" (`/internal/authorize`)                     |
| payment-service | bank-simulator  | HTTP (iç)    | "Blokeyi çek / kaldır, parayı iade et" (`/internal/authorizations/:reference/...`) |
| payment-service | account-service | Kafka        | `PaymentSucceeded` → kafenin bakiyesi artar                                        |
| payment-service | account-service | Kafka        | `PaymentRefunded` → kafenin bakiyesi düşer                                         |

---

## Bir ödemenin yolculuğu

Kafe 42,50 TL'lik bir ödeme alıyor:

```mermaid
sequenceDiagram
    autonumber
    actor K as Kafe
    participant G as api-gateway
    participant A as account-service
    participant P as payment-service
    participant B as bank-simulator
    participant Q as Kafka

    K->>G: POST /v1/payment-intents {amount: 4250}<br/>Idempotency-Key: k1
    G->>A: API key doğru mu? (Redis'te yoksa)
    A-->>G: mer_123
    G->>P: POST /payment-intents (x-merchant-id: mer_123)
    P-->>K: 201 {id: pi_..., status: requires_payment_method}

    K->>G: POST /v1/payment-intents/pi_.../confirm {card}<br/>Idempotency-Key: k2
    G->>P: (yönlendir)
    Note over P: status → processing<br/>attempt oluştur (bankaya sormadan ÖNCE kaydet)
    P->>B: authorize (reference = attempt ID)
    B-->>P: approved ✅
    Note over P: TEK transaction:<br/>ödeme succeeded + outbox'a mektup + idempotency cevabı
    P-->>K: 200 {status: succeeded}

    Note over P,Q: Arka planda, kafeyi bekletmeden
    P->>Q: relay: outbox'taki mektubu gönder, sonra damgala
    Q->>A: consumer: PaymentSucceeded
    Note over A: TEK transaction:<br/>inbox'a eventId + bakiye += 4250
```

Kafe cevabını 7. adımda alıyor. Bakiyenin artması (8–9) arkada oluyor. Kafka o an kapalı olsa bile ödeme API'si çalışmaya devam ediyor, mektup kutuda bekliyor.

---

## Ödeme durumları

```mermaid
stateDiagram-v2
    [*] --> requires_payment_method: create
    requires_payment_method --> canceled: cancel
    requires_payment_method --> processing: confirm
    processing --> succeeded: banka onayladı<br/>(automatic)
    processing --> requires_capture: banka onayladı<br/>(manual, para sadece bloke)
    requires_capture --> succeeded: capture
    requires_capture --> canceled: cancel<br/>veya 5 gün doldu
    processing --> requires_payment_method: banka reddetti<br/>veya bankaya hiç ulaşılamadı
    note right of processing
        Bankanın cevabı kaybolursa
        burada kalır (bank_result_unknown).
        Reconciliation bankaya sorup düzeltir.
    end note
    succeeded --> [*]
    canceled --> [*]
```

- **Ret** bir hata değil, normal bir sonuç: cevap `200`, `lastPaymentError` dolu. Kafe başka bir kartla tekrar deneyebilir.
- **Cevap kaybolursa** (zaman aşımı, bağlantı yarıda koptu) ödeme bilerek `processing`'te bırakılır. Banka parayı çekmiş olabilir; ödemeyi geri alırsak kafe tekrar dener ve para iki kez çekilebilir. Bu ödemeleri [reconciliation](#reconciliation-takılı-ödemeleri-düzeltmek) bankaya sorup düzeltir.
- Durum geçişleri tek SQL komutuyla yapılıyor (`UPDATE ... WHERE status = 'requires_payment_method'`). Aynı anda gelen iki confirm'den sadece biri geçer.
- **İade durumu değiştirmez.** İade edilen ödeme `succeeded` kalır, ne kadarının iade edildiği `amountRefunded` alanında görünür.

---

## Bloke, çekim, iptal, iade

Oteldeki gibi: girişte karttan para **bloke** edilir, çıkışta **çekilir**. Kalmaktan vazgeçersen bloke kalkar, çekildikten sonra sorun çıkarsa para **iade** edilir.

| İşlem                 | API                                                | Müşterinin parası       | Kafenin bakiyesi |
| --------------------- | -------------------------------------------------- | ----------------------- | ---------------- |
| Bloke (authorize)     | `captureMethod: "manual"` ile oluştur ve `confirm` | tutulur, henüz çekilmez | değişmez         |
| Çekim (capture)       | `POST /v1/payment-intents/:id/capture`             | çekilir                 | artar            |
| Blokeyi kaldır (void) | `POST /v1/payment-intents/:id/cancel`              | serbest kalır           | değişmez         |
| İade (refund)         | `POST /v1/refunds`                                 | karta geri döner        | düşer            |

`captureMethod` yazılmazsa `automatic`'tir: onay gelince para hemen çekilir. Bloke edilen ödeme **5 gün** içinde çekilmezse otomatik iptal edilir, müşterinin parası sonsuza kadar kilitli kalmaz.

**İadenin akışı:**

```mermaid
flowchart TB
    req["POST /v1/refunds<br/>{ paymentIntentId, amount? }"] --> reserve["TEK transaction:<br/>payı ayır (amount_refunded += X)<br/>+ iade kaydı pending"]
    reserve --> ask["bankaya gönder<br/>(refundId = ref_...)"]
    ask -->|yapıldı| ok["TEK transaction:<br/>iade succeeded<br/>+ outbox'a PaymentRefunded"]
    ask -->|kesin ret| no["TEK transaction:<br/>iade failed<br/>+ ayrılan payı geri bırak"]
    ask -->|cevap yok| wait["pending kalır,<br/>işçi 30 sn'de bir tekrar dener"]
    wait --> ask
```

Banka kesin reddederse ilk adımda ayrılan payın geri bırakılması bir **telafi (compensation)** işlemidir. Birden çok servise yayılan bu "adım at, olmazsa geri al" zincirine **saga** denir.

| Tuzak                                             | Koruma                                                                                                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| capture ile cancel aynı anda geldi                | `UPDATE ... WHERE status = 'requires_capture'`: sadece biri 1 satır değiştirir, kaybeden **409** alır. Bankaya yalnızca kazananın işi gider |
| İki iade aynı anda geldi, toplamı ödemeyi aşıyor  | `UPDATE ... WHERE amount_refunded + X <= amount`. Pay bankaya gitmeden **önce** ayrılır. Son güvenlik ağı: veritabanında `CHECK` kuralı     |
| capture / void / iade sırasında banka kapalı      | Karar veritabanında durur, işçi 30 sn'de bir tekrar gönderir                                                                                |
| İade bankaya gitti ama cevap kayboldu             | Aynı `refundId` ile tekrar sorulur; banka aynı iadeyi iki kez yapmaz                                                                        |
| İstek ve işçi aynı iadeyi aynı anda sonuçlandırdı | `UPDATE ... WHERE status = 'pending'`: sadece biri mektup yazar. Yoksa kafenin bakiyesi iki kez düşerdi                                     |
| Capture bankaya henüz ulaşmadan iade istendi      | İade, capture iletilene kadar bekler. Yoksa banka "bu para çekilmemiş" deyip iadeyi kalıcı olarak reddederdi                                |
| Kafenin bakiyesi iadeye yetmiyor                  | İade yine yapılır, bakiye **eksiye düşer**. Müşterinin parası kafenin bakiyesine bağlı değildir; eksi bakiye kafenin borcudur               |

---

## Reconciliation: takılı ödemeleri düzeltmek

**Reconciliation** (mutabakat): iki tarafın kayıtlarını karşılaştırıp aynı hale getirmek. Bizim defterimizde ödeme `processing` ("bilmiyorum"), bankanın defterinde ise kesin bir sonuç var. Son sözü banka söyler, çünkü parayı hareket ettiren o.

payment-service içinde, relay'in yanında ayrı bir işçi (`workers/reconciler.js`) çalışır:

```mermaid
flowchart TB
    wake["her 20 saniyede uyan"] --> find["takılı denemeleri bul:<br/>pending VE 40 saniyeden eski"]
    find --> ask["bankaya sor:<br/>POST /internal/authorizations/att_...<br/>{ last4, amount }"]
    ask -->|onaylandı| ok["TEK transaction:<br/>deneme + ödeme succeeded<br/>+ outbox'a mektup"]
    ask -->|reddedildi| no["TEK transaction:<br/>deneme failed,<br/>ödeme requires_payment_method"]
    ask -->|cevap yok| skip["hiçbir şey yapma<br/>(sonraki turda yine bulunur)"]
```

| Tuzak                                                                    | Koruma                                                                                                                                                              |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Banka "hiç görmedim" dedi, ama asıl istek hâlâ yoldaydı ve sonra ulaştı  | Banka sorgu anında deftere **"reddedildi" (`expired_attempt_time`)** yazar. Geç kalan istek aynı reference'ı defterde bulur, para çekmeden aynı cevabı alır         |
| Sorgu ile geç kalan istek bankaya aynı anda geldi                        | `reference` `@unique`: kaydı ilk yazan kazanır, kaybeden kazananın cevabını döner                                                                                   |
| Reconciliation, cevabı birazdan gelecek sağlam bir ödemeye erken dokundu | Sadece **40 saniyeden eski** denemelere bakılır (banka zaman aşımı 5 sn × 2 deneme + pay)                                                                           |
| payment-service'ten iki kopya aynı ödemeyi aynı anda düzeltti            | `UPDATE ... WHERE status = 'pending'`: sadece biri 1 satır değiştirir. Öbürü mektup yazmaz; yoksa farklı eventId'li iki mektup kafenin bakiyesini iki kez artırırdı |
| Ödeme düzeltildi ama mektup yazılamadan çöktü                            | Deneme, ödeme ve mektup tek transaction'da. Çökerse hiçbiri yazılmaz, deneme `pending` kalır ve tekrar denenir                                                      |

GET değil POST: banka kaydı bulamazsa deftere yazıyor. `last4` ve `amount` URL'de değil gövdede, çünkü URL'ler loglara yazılıyor.

---

## Güvenilirlik: para nasıl kaybolmuyor, nasıl iki kez çekilmiyor?

```mermaid
flowchart LR
    subgraph P ["payment-service"]
        direction TB
        tx1["TEK transaction<br/>ödeme = succeeded<br/>+ outbox'a mektup"]
        box[("outbox_events<br/>published_at = null")]
        relay["relay (postacı)<br/>her saniye:<br/>1. damgasızları oku<br/>2. Kafka'ya gönder<br/>3. sonra damgala"]
        tx1 --> box --> relay
    end

    kafka{{"Kafka<br/>payment.events"}}

    subgraph A ["account-service"]
        direction TB
        consumer["consumer"]
        tx2["TEK transaction<br/>inbox'a eventId<br/>+ bakiye artır"]
        dlq{{"payment.events.dlq<br/>(bozuk mektuplar)"}}
        consumer --> tx2
        consumer -.->|"şemaya uymuyor /<br/>kafe yok"| dlq
    end

    relay --> kafka --> consumer
```

| Ne ters gidebilir                                | Koruma                                                                                         |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Ödeme kaydedildi ama mektup gönderilemeden çöktü | **Transactional outbox:** mektup, ödemeyle aynı transaction'da kendi veritabanımıza yazılır    |
| Kafka kapalı                                     | Mektuplar kutuda bekler, relay 5 sn'de bir tekrar dener. Ödeme API'si etkilenmez               |
| Relay gönderdi ama damgalayamadan çöktü          | **En az bir kez teslimat:** önce gönder, sonra damgala. En kötü ihtimalle mektup iki kez gider |
| Aynı mektup iki kez geldi                        | **Inbox:** `processed_messages` tablosu, aynı `eventId` ikinci kez yazılamaz → atlanır         |
| Kafe aynı isteği iki kez gönderdi                | **Idempotency-Key:** saklanan cevap birebir döner, iş tekrar yapılmaz                          |
| Aynı ödemeye aynı anda iki confirm               | Tek SQL komutuyla durum geçişi, sadece biri bankaya gider                                      |
| Bankanın cevabı yolda kayboldu                   | Bankaya **aynı reference** ile tekrar sorulur; banka aynı reference'ı iki kez çekmez           |
| Cevap iki kez kayboldu, ödeme `processing`'te    | **Reconciliation** 40 sn sonra bankaya sorar ve ödemeyi düzeltir                               |
| Kart numarası sızıntısı                          | Veritabanına sadece **son 4 hane + marka** yazılır, CVC asla. Logger bu alanları gizler        |

Kural kısaca: **"Tekrar mı, kayıp mı? Her zaman tekrar."** Tekrarı inbox ayıklayabilir, kaybolan mektubu kimse fark etmez.

Bütün kararlar ve gerekçeleri: [ARCHITECTURE.md](ARCHITECTURE.md)

---

## Çalıştırma

Gerekenler: **Node 24**, **pnpm** (`npm i -g pnpm`), **Docker**.

### Seçenek 1: Her şey Docker'da (tek komut)

```bash
cp .env.example .env
docker compose --profile app up -d --build
```

Altyapıyı, migration'ları ve 4 servisi açar. Dışarıya sadece gateway açık: `http://localhost:3000`.

### Seçenek 2: Geliştirme (servisler bilgisayarda, kod değişince yeniden başlar)

```bash
# 1) Ayar dosyaları
cp .env.example .env
for s in services/*; do cp "$s/.env.example" "$s/.env"; done

# 2) Altyapı: Postgres (5433), Redpanda/Kafka (19092), Redis
docker compose up -d

# 3) Paketler, tablolar, test kartları
pnpm install
pnpm --filter "./services/*" --if-present db:deploy
pnpm --filter @paymentsim/bank-simulator db:seed

# 4) 4 servisi aç
pnpm dev
```

Sonra tarayıcıda **http://localhost:3000/playground** adresini aç. Buradaki test arayüzüyle kafe açıp ödeme alabilir, bakiyenin arttığını izleyebilirsin. Playground sadece geliştirme modunda açık.

Kafka'daki mektupları görmek için Redpanda Console: **http://localhost:8080**

> İki modu aynı anda çalıştırma, ikisi de 3000 portunu ister.

### Test kartları

| Kart numarası         | Sonuç                               |
| --------------------- | ----------------------------------- |
| `4242 4242 4242 4242` | Her zaman onay                      |
| `4000 0000 0000 0002` | Her zaman ret (`card_declined`)     |
| `4000 0000 0000 9995` | 100 TL limit (`insufficient_funds`) |
| `4000 0000 0000 0069` | Süresi dolmuş (`expired_card`)      |

Son kullanma `12/2030`, CVC `123`. Yanlış CVC → `incorrect_cvc`.

---

## API örnekleri

Bütün tutarlar **kuruş** cinsinden tam sayı: `4250` = 42,50 TL.

```bash
# Kafe kaydı → cevapta API key (sadece bir kez gösterilir)
curl -X POST http://localhost:3000/v1/merchants \
  -H "content-type: application/json" \
  -d '{"name": "Köşe Kafe", "email": "kose@ornek.com"}'

KEY=sk_test_...

# Ödeme niyeti oluştur
curl -X POST http://localhost:3000/v1/payment-intents \
  -H "authorization: Bearer $KEY" -H "idempotency-key: siparis-1" \
  -H "content-type: application/json" \
  -d '{"amount": 4250, "description": "2 kahve"}'

# Kartla onayla
curl -X POST http://localhost:3000/v1/payment-intents/pi_.../confirm \
  -H "authorization: Bearer $KEY" -H "idempotency-key: siparis-1-odeme" \
  -H "content-type: application/json" \
  -d '{"card": {"number": "4242424242424242", "expMonth": 12, "expYear": 2030, "cvc": "123"}}'

# Bakiye
curl http://localhost:3000/v1/merchants/me/balance -H "authorization: Bearer $KEY"

# 10 TL'sini iade et (amount yazılmazsa kalanın tamamı iade edilir)
curl -X POST http://localhost:3000/v1/refunds \
  -H "authorization: Bearer $KEY" -H "idempotency-key: siparis-1-iade" \
  -H "content-type: application/json" \
  -d '{"paymentIntentId": "pi_...", "amount": 1000}'

# Önce bloke et, sonra çek: oluştururken captureMethod "manual", confirm'den sonra capture
curl -X POST http://localhost:3000/v1/payment-intents/pi_.../capture \
  -H "authorization: Bearer $KEY"
```

| Endpoint                               | Ne yapar                                       |
| -------------------------------------- | ---------------------------------------------- |
| `POST /v1/merchants`                   | Kafe kaydı (IP başına 10/dk)                   |
| `GET /v1/merchants/me/balance`         | Kafenin bakiyesi                               |
| `POST /v1/payment-intents`             | Ödeme niyeti oluştur (Idempotency-Key zorunlu) |
| `GET /v1/payment-intents/:id`          | Ödemenin son durumu                            |
| `POST /v1/payment-intents/:id/confirm` | Kartla onayla (Idempotency-Key zorunlu)        |
| `POST /v1/payment-intents/:id/capture` | Bloke edilen parayı çek                        |
| `POST /v1/payment-intents/:id/cancel`  | İptal et (bloke varsa kaldırır)                |
| `POST /v1/refunds`                     | Tam veya kısmi iade (Idempotency-Key zorunlu)  |
| `GET /v1/refunds/:id`                  | İadenin son durumu                             |

Hatalar her zaman aynı formatta: `{ "error": { "code": "...", "message": "..." } }`

---

## Testler

```bash
docker compose up -d   # testler gerçek Postgres kullanıyor
pnpm test
```

- **Entegrasyon testleri, gerçek Postgres ile.** Transaction geri alma ve "bu kayıt zaten var" hatası Postgres'in kendi davranışı, sahte bir veritabanıyla test edilemez.
- Her servis kendi **ayrı test veritabanını** kullanır (`account_test`, `payment_test`, `bank_test`). Geliştirme verine dokunulmaz; test veritabanı yoksa kendiliğinden oluşturulur.
- Banka ve Kafka testlerde **sahte**. Böylece "cevap yolda kayboldu" ya da "Kafka gönderirken çöktü" gibi durumlar istenen an oluşturulabiliyor.
- Kritik kurallar kod bilerek bozularak da denendi: korunan kural kaldırılınca ilgili test kırmızı oluyor.
- Her push'ta GitHub Actions lint, format ve testleri çalıştırır.

| Test dosyası                                           | Neyi koruyor                                                                                                                                |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `account-service/test/balance.service.test.js`         | Inbox: aynı mektup (aynı anda bile) bakiyeyi bir kez değiştirir; iade bakiyeyi düşürür, eksiye inebilir; kafe yoksa inbox kaydı geri alınır |
| `account-service/test/payment-events.consumer.test.js` | Mektup türüne göre doğru işe gider, bozuk mektup kaybolmaz (bozuk mektup kutusu)                                                            |
| `payment-service/test/confirm.test.js`                 | Idempotency, eşzamanlı confirm, ret, banka kapalı, cevap kaybolursa aynı reference / processing                                             |
| `payment-service/test/capture.test.js`                 | Bloke bakiyeyi artırmaz, capture / cancel yarışında tek kazanan, banka kapalıyken bekleme, 5 gün sonra otomatik iptal                       |
| `payment-service/test/refund.test.js`                  | İadeler toplamı aşamaz, banka kapalıyken aynı ID ile tekrar, kesin rette pay geri bırakılır, tek mektup                                     |
| `payment-service/test/outbox-relay.test.js`            | Kafka kapalıyken bekleme, gönderme sırasında çökme, en az bir kez teslimat                                                                  |
| `payment-service/test/reconciler.test.js`              | Takılı ödeme onay/ret ile düzelir, yeni denemeye dokunulmaz, banka kapalıyken bekler, iki kopya aynı anda → tek mektup                      |
| `bank-simulator/test/resolve.test.js`                  | "Ne oldu?" sorgusu: görülmemiş reference kapanır, geç kalan çekim para çekemez, yarışta tek kazanan                                         |
| `bank-simulator/test/hold.test.js`                     | Bankada bloke / çekim / void / iade: kart limiti her durumda doğru, aynı iade iki kez yapılmaz                                              |

---

## Teknolojiler

| Konu       | Seçim                                                      |
| ---------- | ---------------------------------------------------------- |
| Dil        | JavaScript (ESM), Node.js 24                               |
| Web        | Express 5                                                  |
| Veritabanı | PostgreSQL 18 + Prisma 7                                   |
| Mesajlaşma | Redpanda (Kafka uyumlu) + `@confluentinc/kafka-javascript` |
| Cache      | Redis (API key cache, rate limit)                          |
| Doğrulama  | Zod (HTTP istekleri ve Kafka mektupları)                   |
| Log        | pino                                                       |
| Test       | `node:test` (Node'un kendi test aracı)                     |
| Monorepo   | pnpm workspaces (`services/*`, `packages/*`)               |
| Altyapı    | Docker Compose, GitHub Actions                             |

Katmanlar her serviste aynı: `routes → controller → service → repository`. Parçalar her servisin `container.js` dosyasında elle birbirine bağlanıyor.

```
paysim/
├── services/
│   ├── api-gateway/        (+ playground/: test arayüzü)
│   ├── account-service/
│   ├── payment-service/
│   └── bank-simulator/
├── packages/               (events, kafka, http, logger)
├── infra/postgres/init/    (servis başına veritabanı + kullanıcı)
├── docker-compose.yml
├── Dockerfile              (tek Dockerfile, servis SERVICE argümanıyla seçilir)
└── ARCHITECTURE.md         (bütün kararlar ve gerekçeleri)
```

---

## Yol haritası

| Faz   | Kapsam                                                                                                   | Durum |
| ----- | -------------------------------------------------------------------------------------------------------- | ----- |
| **1** | Gateway, ödeme oluştur / onayla / iptal, bakiye, Kafka + outbox + inbox, idempotency, Redis              | ✅    |
| **2** | ✅ Reconciliation · ✅ authorize / capture / void / refund (saga) · settlement (T+1) · kart tokenization | ⏳    |
| **3** | Ledger (çift taraflı muhasebe), taksit, abonelik                                                         |       |
| **4** | Observability (OpenTelemetry, Grafana)                                                                   |       |

---

Kartlar ve banka sahtedir; gerçek para veya gerçek kart bilgisi kullanılmaz. Proje öğrenme amaçlıdır.
