import type { Router } from 'express';

import type { Tx } from '../../shared/db/index.js';
import type { PermissionPolicy, SessionInfo } from '../../shared/http/index.js';
import { auditModule } from '../audit/index.js';
import { tenantsModule } from '../tenants/index.js';

import { AccountsController } from './api/accounts.controller.js';
import { RolesController } from './api/roles.controller.js';
import { UsersController } from './api/users.controller.js';
import { usersRouter } from './api/users.router.js';
import { AccountsService } from './application/accounts.service.js';
import { RolesService } from './application/roles.service.js';
import { UsersService } from './application/users.service.js';
import {
  can,
  canUseSuspendedTenant,
  resolveEffectivePermissions,
  type EffectivePermissions,
} from './domain/effective-permissions.js';
import type { Permission } from './domain/permissions.js';
import type { PermissionsRepository } from './domain/permissions.repository.js';
import { PrismaPermissionsRepository } from './infrastructure/prisma-permissions.repository.js';
import { PrismaRolesRepository } from './infrastructure/prisma-roles.repository.js';
import { PrismaUserRepository } from './infrastructure/prisma-user.repository.js';

/**
 * Configuracion del modulo `users`.
 *
 * Unico lugar donde `application/` e `infrastructure/` se encuentran.
 */
export interface UsersModule {
  readonly service: UsersService;
  /**
   * La mitad de `puede()` que sabe leer: carga los permisos efectivos del
   * usuario dentro de la transaccion del local.
   *
   * Se exporta para que las rutas protegidas de cualquier modulo la pasen a
   * `permissionRoute` (shared/http), que es generica y no conoce este modulo.
   */
  readonly loadPermissions: (tx: Tx, userId: string) => Promise<EffectivePermissions>;
  /** La otra mitad: evalua. Es `can()` del dominio, sin envolver. */
  readonly can: typeof can;
}

/**
 * Lee las asignaciones y las pasa por la regla del dominio.
 *
 * La regla (el Dueno tiene todo por calculo, los permisos de alcance total solo
 * valen con asignacion global) vive en `resolveEffectivePermissions` y no se
 * repite aca.
 */
function makeLoadPermissions(permissions: PermissionsRepository) {
  return async (tx: Tx, userId: string): Promise<EffectivePermissions> =>
    resolveEffectivePermissions(await permissions.loadAssignments(tx, userId));
}

export function createUsersModule(): UsersModule {
  return {
    service: new UsersService(new PrismaUserRepository()),
    loadPermissions: makeLoadPermissions(new PrismaPermissionsRepository()),
    can,
  };
}

export const usersModule = createUsersModule();

/**
 * Arma las rutas del modulo.
 *
 * **Por que esto no es `usersModule.routes`.** Las rutas necesitan validar la
 * sesion, y eso lo sabe hacer `auth` — que ya importa a `users` para calcular
 * los permisos de `/auth/me`. Si este modulo importara `authModule`, el ciclo
 * seria real, y con dos singletons que se evaluan al importar
 * (`export const authModule = createAuthModule()`) reventaria por TDZ: un error
 * de "no se puede acceder antes de inicializar", lejos de la causa.
 *
 * Asi que la dependencia va al reves: `src/app.ts`, que importa los dos
 * modulos, le pasa `authModule.validateSession`.
 */
/**
 * Arma la politica de permisos que consumen los envoltorios de `shared/http`.
 *
 * Vive aca porque este modulo es el que conoce el catalogo y el calculo de
 * permisos efectivos. La exporta para que `src/app.ts` la arme UNA vez y la
 * reparta a todos los routers: los demas modulos no pueden importar a `users`
 * cuando `users` ya los importa a ellos (pasa con `tenants`, que resuelve el
 * slug), y tener dos armados de la misma politica seria pedir que un dia difieran.
 */
export function createPermissionPolicy(deps: {
  validateSession: (tx: Tx, token: string) => Promise<SessionInfo | null>;
  cookieName: string;
}): PermissionPolicy<EffectivePermissions, Permission> {
  return {
    cookieName: deps.cookieName,
    validateSession: deps.validateSession,
    loadPermissions: usersModule.loadPermissions,
    can: usersModule.can,
    canUseSuspendedTenant,
  };
}

export function createUsersRouter(deps: {
  policy: PermissionPolicy<EffectivePermissions, Permission>;
  /**
   * Cierra todas las sesiones de un usuario. La trae `auth`, por `src/app.ts`:
   * si este modulo lo importara habria un ciclo.
   */
  revokeAllSessionsOf: (tx: Tx, userId: string) => Promise<number>;
}): Router {
  const policy = deps.policy;

  const roles = new RolesController(
    new RolesService(new PrismaRolesRepository(), auditModule.service),
  );

  const accounts = new AccountsController(
    new AccountsService(
      new PrismaUserRepository(),
      auditModule.service,
      deps.revokeAllSessionsOf,
      usersModule.loadPermissions,
    ),
  );

  return usersRouter(new UsersController(), roles, accounts, {
    resolveTenant: (slug) => tenantsModule.service.resolveBySlug(slug),
    policy,
  });
}
