import { createMerchantController } from './controllers/merchant.controller.js';
import { createMerchantRepository } from './repositories/merchant.repository.js';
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
  const merchantRepository = createMerchantRepository(prisma);
  const merchantService = createMerchantService({ merchantRepository });
  const merchantController = createMerchantController({ merchantService });

  return { merchantController };
}
