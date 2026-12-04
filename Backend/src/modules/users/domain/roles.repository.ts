import type { Tx } from '../../../shared/db/index.js';

import type { Permission } from './permissions.js';

/**
 * Puerto de los roles.
 *
 * Las escrituras que llevan `version` devuelven `null` cuando la version no es
 * la actual, en vez de lanzar: la decision de responder 409 es del caso de uso,
 * no del repositorio. El chequeo va en el `WHERE` del UPDATE y no en una lectura
 * previa, porque entre leer y escribir otra request puede meterse.
 *
 * docs/Backend: "Control de ediciones simultaneas".
 */

/** Un rol en el listado. */
export interface RoleSummary {
  readonly id: string;
  readonly name: string;
  readonly isSystem: boolean;
  readonly templateKey: string | null;
  readonly version: number;
  /** Cuantos usuarios lo tienen asignado. El frontend decide si ofrece borrarlo. */
  readonly users: number;
  readonly permissionCount: number;
}

/** Un rol con sus permisos. */
export interface RoleDetail extends RoleSummary {
  readonly permissions: readonly Permission[];
}

export interface RolesRepository {
  list(tx: Tx): Promise<readonly RoleSummary[]>;

  /** `null` si no existe en este local. */
  findById(tx: Tx, roleId: string): Promise<RoleDetail | null>;

  /** Devuelve el id. Lanza si el nombre ya existe: lo traduce el caso de uso. */
  create(tx: Tx, data: { tenantId: string; name: string }): Promise<string>;

  /** `null` si la version no era la actual. */
  rename(
    tx: Tx,
    data: { roleId: string; name: string; version: number },
  ): Promise<{ version: number } | null>;

  /**
   * Reemplaza el conjunto completo de permisos.
   *
   * `null` si la version no era la actual.
   */
  replacePermissions(
    tx: Tx,
    data: {
      tenantId: string;
      roleId: string;
      permissions: readonly Permission[];
      version: number;
    },
  ): Promise<{ version: number } | null>;

  /** `false` si la version no era la actual. */
  remove(tx: Tx, data: { roleId: string; version: number }): Promise<boolean>;
}
