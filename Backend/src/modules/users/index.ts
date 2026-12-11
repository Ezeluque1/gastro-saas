// Interfaz publica del modulo `users`.
export {
  usersModule,
  createUsersModule,
  createUsersRouter,
  createPermissionPolicy,
} from './users.module.js';
export type { UsersModule } from './users.module.js';

export { UsersController } from './api/users.controller.js';
export { RolesController } from './api/roles.controller.js';
export { AccountsController } from './api/accounts.controller.js';
export { usersRouter } from './api/users.router.js';
export type { UsersRouterDeps } from './api/users.router.js';

export { UsersService } from './application/users.service.js';
export { RolesService } from './application/roles.service.js';
export { AccountsService } from './application/accounts.service.js';
export type { TemporaryPasswordIssued, Actor } from './application/accounts.service.js';
export type { CreatedRoles, CreatedOwner } from './application/users.service.js';

// Los puertos se exportan para poder inyectar un doble al construir el service
// o la politica de permisos en una prueba.
export type {
  UserRepository,
  TenantProvisioning,
  UserSummary,
  UserDetail,
  UserFilters,
  BranchRoleInput,
  BranchRoleView,
} from './domain/user.repository.js';
export type { PermissionsRepository } from './domain/permissions.repository.js';
export type {
  RolesRepository,
  RoleSummary,
  RoleDetail,
} from './domain/roles.repository.js';

export {
  generateTemporaryPassword,
  temporaryPasswordExpiresAt,
  TEMPORARY_PASSWORD_TTL_HOURS,
} from './domain/temporary-password.js';

export {
  roleRank,
  canResetPasswordOf,
  wouldLeaveNoOwner,
  lastOwnerError,
  cannotResetError,
} from './domain/user-rules.js';

export {
  canEditPermissions,
  canDelete,
  canRename,
  systemRoleLockedError,
  roleInUseError,
} from './domain/roles.js';

export {
  createActivationToken,
  hashActivationToken,
  buildActivationLink,
  ACTIVATION_TOKEN_TTL_HOURS,
} from './domain/activation-token.js';
export type { ActivationToken } from './domain/activation-token.js';

export {
  PERMISSIONS,
  ALL_PERMISSIONS,
  ROLE_TEMPLATES,
  ROLE_TEMPLATE_KEYS,
  TENANT_WIDE_PERMISSIONS,
  OWNER_HAS_ALL_PERMISSIONS,
  PERMISSIONS_NOT_IN_TEMPLATE,
  isPermission,
} from './domain/permissions.js';
export type { Permission, RoleTemplate, RoleTemplateKey } from './domain/permissions.js';

export {
  resolveEffectivePermissions,
  can,
  canUseSuspendedTenant,
} from './domain/effective-permissions.js';
export type {
  RoleAssignment,
  EffectivePermissions,
} from './domain/effective-permissions.js';
