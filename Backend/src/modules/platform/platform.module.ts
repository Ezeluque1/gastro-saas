import { tenantsModule } from '../tenants/index.js';
import { usersModule } from '../users/index.js';

import { PlatformService } from './application/platform.service.js';
import { SqlPlatformAudit } from './infrastructure/sql-platform-audit.repository.js';

/**
 * Configuracion del modulo `platform`.
 *
 * Es el unico modulo que depende de otros dos (`tenants` y `users`), y los usa
 * por su SERVICE, nunca por su repository. Aca se ve la composicion completa
 * del alta de un local.
 */
export interface PlatformModule {
  readonly service: PlatformService;
}

export function createPlatformModule(): PlatformModule {
  return {
    service: new PlatformService(
      tenantsModule.service,
      usersModule.service,
      new SqlPlatformAudit(),
    ),
  };
}

export const platformModule = createPlatformModule();
