import { TenantsService } from './application/tenants.service.js';
import { PrismaTenantRepository } from './infrastructure/prisma-tenant.repository.js';
import { SqlTenantResolver } from './infrastructure/sql-tenant.resolver.js';

/**
 * Configuracion del modulo `tenants`.
 *
 * Instancia las implementaciones concretas de los puertos y las inyecta en el
 * service. Es el UNICO lugar del modulo donde `application/` e
 * `infrastructure/` se encuentran: el service solo conoce las interfaces de
 * `domain/`.
 *
 * La composicion es a mano, sin contenedor de inyeccion: con un monolito
 * modular se lee mejor y no agrega una pieza mas que entender.
 */
export interface TenantsModule {
  readonly service: TenantsService;
}

export function createTenantsModule(): TenantsModule {
  return {
    service: new TenantsService(new PrismaTenantRepository(), new SqlTenantResolver()),
  };
}

/** Instancia que usa la aplicacion. Las pruebas pueden armar la suya con dobles. */
export const tenantsModule = createTenantsModule();
