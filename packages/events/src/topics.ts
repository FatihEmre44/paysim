/**
 * Kafka topic isimleri.
 * Kural: her servisin kendi event kutusu var → `<servis>.events`
 * Topic isimlerini kodda string olarak elle yazmak yerine buradan import et —
 * yazım hatası derleme anında yakalanır.
 */
export const Topics = {
  PAYMENT_EVENTS: 'payment.events',
} as const;

export type Topic = (typeof Topics)[keyof typeof Topics];
