import { createKafka } from '@paymentsim/kafka';
import { createApiKeyController } from './controllers/api-key.controller.js';
import { createBalanceController } from './controllers/balance.controller.js';
import { createMerchantController } from './controllers/merchant.controller.js';
import { createApiKeyRepository } from './repositories/api-key.repository.js';
import { createBalanceRepository } from './repositories/balance.repository.js';
import { createMerchantRepository } from './repositories/merchant.repository.js';
import { createProcessedMessageRepository } from './repositories/processed-message.repository.js';
import { createSettlementRepository } from './repositories/settlement.repository.js';
import { createApiKeyService } from './services/api-key.service.js';
import { createBalanceService } from './services/balance.service.js';
import { createMerchantService } from './services/merchant.service.js';
import { createPaymentEventsConsumer } from './workers/payment-events.consumer.js';
import { createSettlementWorker } from './workers/settlement.worker.js';

/**
 * Bütün parçaları birbirine bağladığımız TEK yer.
 *
 *   prisma → repository → service → controller
 *
 * Her katman ihtiyacı olanı parametre olarak alır, kendisi `new`lemez/import etmez.
 * Böylece "kim neye bağlı?" sorusunun cevabı bu dosyada bir bakışta görünür
 * ve testlerde gerçek veritabanı yerine sahte bir repository verebiliriz.
 */
export function createContainer({ prisma, logger, config }) {
  // merchant kaydı
  const merchantRepository = createMerchantRepository(prisma);
  const merchantService = createMerchantService({ merchantRepository });
  const merchantController = createMerchantController({ merchantService });

  // API key doğrulama
  const apiKeyRepository = createApiKeyRepository(prisma);
  const apiKeyService = createApiKeyService({ apiKeyRepository });
  const apiKeyController = createApiKeyController({ apiKeyService });

  // bakiye
  const balanceRepository = createBalanceRepository(prisma);
  const processedMessageRepository = createProcessedMessageRepository(prisma);
  const settlementRepository = createSettlementRepository(prisma);
  const balanceService = createBalanceService({
    balanceRepository,
    processedMessageRepository,
    settlementRepository,
    transaction: (fn) => prisma.$transaction(fn),
  });
  const balanceController = createBalanceController({ balanceService });

  // Kafka'dan ödeme mektuplarını alıp bakiyeyi değiştiren consumer (main.js başlatır/durdurur)
  const kafka = createKafka({ brokers: config.KAFKA_BROKERS, clientId: 'account-service', logger });
  const paymentEventsConsumer = createPaymentEventsConsumer({
    kafka,
    balanceService,
    logger: logger.child({ component: 'payment-events-consumer' }),
  });

  // Vakti gelen parayı pending'den available'a taşır (main.js başlatır/durdurur)
  const settlementWorker = createSettlementWorker({
    settlementRepository,
    balanceService,
    logger: logger.child({ component: 'settlement' }),
  });

  return {
    merchantController,
    apiKeyController,
    balanceController,
    paymentEventsConsumer,
    settlementWorker,
  };
}
