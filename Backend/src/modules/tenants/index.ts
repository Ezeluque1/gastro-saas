// Interfaz publica del modulo `tenants`.
//
// Los demas modulos importan SOLO desde aca, nunca de api/, application/,
// domain/ ni infrastructure/. Una regla de ESLint lo hace cumplir.
//
// Otro modulo usa este a traves de su SERVICE, nunca de su repository.
export {
  tenantsModule,
  createTenantsModule,
  createTenantsRouter,
} from './tenants.module.js';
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

export { BranchesService } from './application/branches.service.js';
export type { BranchScope, BranchInput } from './application/branches.service.js';

export { BranchesController } from './api/branches.controller.js';

export {
  WEEKDAYS,
  MAX_RANGES_PER_DAY,
  parseTime,
  checkSchedule,
  describeScheduleProblem,
} from './domain/schedule.js';
export type { Schedule, Weekday, TimeRange, ScheduleProblem } from './domain/schedule.js';

export {
  planLimitReachedError,
  lastBranchError,
  canDeactivateBranch,
} from './domain/branch.js';

export type {
  BranchRepository,
  BranchView,
  TenantPlanInfo,
} from './domain/branch.repository.js';

export { SettingsService } from './application/settings.service.js';
export { SettingsController } from './api/settings.controller.js';

export {
  ROUNDING_STEPS,
  DEFAULT_ROUNDING,
  DEFAULT_CURRENCY,
  DEFAULT_PREFERENCES,
  readPreferences,
  normalizeAmount,
} from './domain/settings.js';
export type { RoundingStep, TenantPreferences, Amount } from './domain/settings.js';

export type {
  SettingsRepository,
  SettingsView,
  SettingsInput,
} from './domain/settings.repository.js';

export { PaymentMethodsService } from './application/payment-methods.service.js';
export { PaymentMethodsController } from './api/payment-methods.controller.js';
export type {
  PaymentMethodRepository,
  PaymentMethodView,
  PaymentMethodType,
} from './domain/payment-method.repository.js';
