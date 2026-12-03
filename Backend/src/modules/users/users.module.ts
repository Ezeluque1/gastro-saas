import type { Tx } from '../../shared/db/index.js';

import { UsersService } from './application/users.service.js';
import {
  can,
  resolveEffectivePermissions,
  type EffectivePermissions,
} from './domain/effective-permissions.js';
import type { PermissionsRepository } from './domain/permissions.repository.js';
import { PrismaPermissionsRepository } from './infrastructure/prisma-permissions.repository.js';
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
