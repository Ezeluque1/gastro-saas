// Interfaz publica del modulo `tenants`.
//
// Los demas modulos importan SOLO desde aca, nunca de api/, application/,
// domain/ ni infrastructure/. Una regla de ESLint lo hace cumplir.
//
// Otro modulo usa este a traves de su SERVICE, nunca de su repository.
export { tenantsModule, createTenantsModule } from './tenants.module.js';
export type { TenantsModule } from './tenants.module.js';

export { TenantsService } from './application/tenants.service.js';
export type { CreatedTenantParts } from './application/tenants.service.js';

export { createTenantSchema, slugSchema } from './api/tenants.schemas.js';
export type { CreateTenantInput } from './api/tenants.schemas.js';

export {
  RESERVED_SLUGS,
  checkSlug,
  INITIAL_TENANT_STATUS,
  DEFAULT_TIMEZONE,
  DEFAULT_BUSINESS_DAY_CUTOFF,
} from './domain/tenant.js';
export type {
  ResolvedTenant,
  TenantStatus,
  NewTenant,
  SlugProblem,
} from './domain/tenant.js';

// Los puertos se exportan para que otro modulo pueda inyectar un doble al
// construir este service en una prueba.
export type { TenantRepository, TenantResolverPort } from './domain/tenant.repository.js';
