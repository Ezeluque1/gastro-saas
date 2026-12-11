import type { Router } from 'express';

import type { PermissionPolicy } from '../../shared/http/index.js';
import { auditModule } from '../audit/index.js';

import type { EffectivePermissions, Permission } from '../users/index.js';

import { BranchesController } from './api/branches.controller.js';
import { PaymentMethodsController } from './api/payment-methods.controller.js';
import { SettingsController } from './api/settings.controller.js';
import { tenantsRouter } from './api/tenants.router.js';
import { BranchesService } from './application/branches.service.js';
import { PaymentMethodsService } from './application/payment-methods.service.js';
import { SettingsService } from './application/settings.service.js';
import { TenantsService } from './application/tenants.service.js';
import { PrismaBranchRepository } from './infrastructure/prisma-branch.repository.js';
import { PrismaPaymentMethodRepository } from './infrastructure/prisma-payment-method.repository.js';
import { PrismaSettingsRepository } from './infrastructure/prisma-settings.repository.js';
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

/**
 * Arma las rutas del modulo.
 *
 * La politica de permisos llega desde afuera, por la misma razon que en `users`:
 * la arma `users` y este modulo no lo puede importar, porque `users` ya lo
 * importa a el para resolver el slug. `src/app.ts`, que conoce a los tres, es el
 * que la reparte.
 */
export function createTenantsRouter(deps: {
  policy: PermissionPolicy<EffectivePermissions, Permission>;
}): Router {
  const branches = new BranchesController(
    new BranchesService(new PrismaBranchRepository(), auditModule.service),
  );

  const settings = new SettingsController(
    new SettingsService(new PrismaSettingsRepository(), auditModule.service),
  );

  const paymentMethods = new PaymentMethodsController(
    new PaymentMethodsService(new PrismaPaymentMethodRepository(), auditModule.service),
  );

  return tenantsRouter(branches, settings, paymentMethods, {
    resolveTenant: (slug) => tenantsModule.service.resolveBySlug(slug),
    policy: deps.policy,
  });
}
