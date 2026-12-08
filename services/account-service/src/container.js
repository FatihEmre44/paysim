import { createApiKeyController } from './controllers/api-key.controller.js';
import { createMerchantController } from './controllers/merchant.controller.js';
import { createApiKeyRepository } from './repositories/api-key.repository.js';
import { createMerchantRepository } from './repositories/merchant.repository.js';
import { createApiKeyService } from './services/api-key.service.js';
import { createMerchantService } from './services/merchant.service.js';

/**
 * Bütün parçaları birbirine bağladığımız TEK yer.
 *
 *   prisma → repository → service → controller
 *
 * Her katman ihtiyacı olanı parametre olarak alır, kendisi `new`lemez/import etmez.
 * Böylece "kim neye bağlı?" sorusunun cevabı bu dosyada bir bakışta görünür
 * ve testlerde gerçek veritabanı yerine sahte bir repository verebiliriz.
 */
export function createContainer({ prisma }) {
  // merchant kaydı
  const merchantRepository = createMerchantRepository(prisma);
  const merchantService = createMerchantService({ merchantRepository });
  const merchantController = createMerchantController({ merchantService });

  // API key doğrulama
  const apiKeyRepository = createApiKeyRepository(prisma);
  const apiKeyService = createApiKeyService({ apiKeyRepository });
  const apiKeyController = createApiKeyController({ apiKeyService });

  return { merchantController, apiKeyController };
}
