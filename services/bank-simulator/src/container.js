import { createAuthorizationController } from './controllers/authorization.controller.js';
import { createAuthorizationRepository } from './repositories/authorization.repository.js';
import { createCardRepository } from './repositories/card.repository.js';
import { createAuthorizationService } from './services/authorization.service.js';

/**
 * Parçaları birbirine bağladığımız tek yer (account-service'teki gibi).
 *
 *   prisma → repository'ler → service → controller
 */
export function createContainer({ prisma, logger }) {
  const cardRepository = createCardRepository(prisma);
  const authorizationRepository = createAuthorizationRepository(prisma);
  const authorizationService = createAuthorizationService({
    cardRepository,
    authorizationRepository,
    logger,
  });
  const authorizationController = createAuthorizationController({ authorizationService });

  return { authorizationController };
}
