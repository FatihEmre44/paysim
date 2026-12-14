/**
 * Kafka topic isimleri.
 * Kural: her servisin kendi event kutusu var → `<servis>.events`
 *
 * Topic isimlerini kodda elle yazmak yerine buradan import et.
 * 'payment.evnets' gibi bir yazım hatası yaparsan Kafka sessizce YENİ bir topic açar
 * ve mesajlar kaybolmuş gibi görünür. Sabit kullanınca bu risk kalkar.
 */
export const Topics = Object.freeze({
  PAYMENT_EVENTS: 'payment.events',
  // Bozuk mektup kutusu (dead-letter): işlenemeyen payment.events mektupları buraya atılır.
  // Kaybolmazlar; sonradan incelenip düzeltilebilir.
  PAYMENT_EVENTS_DLQ: 'payment.events.dlq',
});
