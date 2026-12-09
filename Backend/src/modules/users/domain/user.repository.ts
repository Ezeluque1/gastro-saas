import type { Tx } from '../../../shared/db/index.js';

import type { Permission, RoleTemplateKey } from './permissions.js';

/**
 * Puertos del modulo `users`: las INTERFACES, no las implementaciones.
 *
 * Viven en `domain/` para que `application/` dependa de una interfaz y no de
 * Prisma.
 */
/** Metodos que usa `create_tenant` al armar un local nuevo. */
export interface TenantProvisioning {
  /** Devuelve el id del rol creado. */
  createRole(
    tx: Tx,
    data: {
      tenantId: string;
      name: string;
      isSystem: boolean;
      templateKey: RoleTemplateKey | null;
    },
  ): Promise<string>;

  /** Devuelve cuantas filas de permisos se escribieron. */
  grantPermissions(
    tx: Tx,
    data: { tenantId: string; roleId: string; permissions: readonly Permission[] },
  ): Promise<number>;

  /** Devuelve el id del usuario creado. */
  createUser(
    tx: Tx,
    data: {
      tenantId: string;
      login: string;
      name: string;
      email: string | null;
      activationTokenHash: string | null;
      activationExpiresAt: Date | null;
    },
  ): Promise<string>;

  /** `branchId` nulo significa "el mismo rol en todas las sucursales". */
  assignRole(
    tx: Tx,
    data: { tenantId: string; userId: string; branchId: string | null; roleId: string },
  ): Promise<void>;
}

/* -------------------------------------------------------------------------- */
/* Administracion de usuarios (fase 2.3)                                      */
/* -------------------------------------------------------------------------- */

/**
 * Lo de arriba lo usa `create_tenant` para dejar armado un local nuevo. Lo que
 * sigue son los endpoints de `/users`, que atienden el dia a dia del local.
 *
 * Es el mismo puerto porque es el mismo agregado — un usuario del local —, pero
 * los llamadores son distintos y conviene no confundirlos al leer.
 */

/** Una asignacion de rol, como la manda el cliente. */
export interface BranchRoleInput {
  /** `null` significa "el mismo rol en todas las sucursales". */
  readonly branchId: string | null;
  readonly roleId: string;
}

/** Una asignacion ya resuelta, con los nombres para mostrar. */
export interface BranchRoleView extends BranchRoleInput {
  readonly branchName: string | null;
  readonly roleName: string;
  readonly templateKey: string | null;
}

/** Un usuario en el listado. */
export interface UserSummary {
  readonly id: string;
  readonly login: string;
  readonly name: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly active: boolean;
  /** Si tiene una clave temporal sin cambiar. */
  readonly mustChangePassword: boolean;
  /** Vencimiento de la clave temporal, o `null` si la clave es definitiva. */
  readonly passwordExpiresAt: Date | null;
  readonly version: number;
  readonly createdAt: Date;
}

/** Un usuario con sus asignaciones. */
export interface UserDetail extends UserSummary {
  readonly branchRoles: readonly BranchRoleView[];
}

/** Filtros de `GET /users`. */
export interface UserFilters {
  readonly roleId?: string;
  readonly branchId?: string;
  readonly active?: boolean;
  /** Texto libre sobre login y nombre. */
  readonly q?: string;
}

export interface UserRepository extends TenantProvisioning {
  list(tx: Tx, filters: UserFilters): Promise<readonly UserSummary[]>;

  /** `null` si no existe en este local. */
  findDetailById(tx: Tx, userId: string): Promise<UserDetail | null>;

  /**
   * Crea el usuario con su clave temporal y sus asignaciones, en una sola
   * operacion.
   *
   * Va junto y no en tres llamadas porque un usuario sin rol no puede nada y un
   * usuario sin clave no puede entrar: son estados que no deberian existir ni
   * por un instante. La transaccion de la request ya lo garantiza, pero tenerlo
   * en un metodo lo deja explicito.
   */
  createWithRoles(
    tx: Tx,
    data: {
      tenantId: string;
      login: string;
      name: string;
      email: string | null;
      passwordHash: string;
      passwordExpiresAt: Date;
      branchRoles: readonly BranchRoleInput[];
    },
  ): Promise<string>;

  /** `null` si la version no era la actual. */
  updateProfile(
    tx: Tx,
    data: {
      userId: string;
      name: string;
      email: string | null;
      version: number;
    },
  ): Promise<{ version: number } | null>;

  /** Reemplaza el conjunto de asignaciones. `null` si la version no era la actual. */
  replaceBranchRoles(
    tx: Tx,
    data: {
      tenantId: string;
      userId: string;
      branchRoles: readonly BranchRoleInput[];
      version: number;
    },
  ): Promise<{ version: number } | null>;

  /** Baja logica. `null` si la version no era la actual. */
  deactivate(
    tx: Tx,
    data: { userId: string; version: number },
  ): Promise<{ version: number } | null>;

  /**
   * Deshace la baja. `null` si la version no era la actual.
   *
   * NO toca la clave ni las sesiones: las sesiones viejas quedaron revocadas al
   * dar de baja, asi que el usuario vuelve a entrar con su clave de siempre. Si
   * tambien hay que darle una clave nueva, para eso esta el restablecimiento.
   */
  reactivate(
    tx: Tx,
    data: { userId: string; version: number },
  ): Promise<{ version: number } | null>;

  /** Deja una clave temporal nueva y marca que hay que cambiarla. */
  setTemporaryPassword(
    tx: Tx,
    data: { userId: string; passwordHash: string; passwordExpiresAt: Date },
  ): Promise<void>;

  /**
   * Cuantos OTROS usuarios activos tienen el rol de plantilla `owner`.
   *
   * Excluye al usuario indicado, que es justamente el que se esta por tocar.
   */
  countOtherActiveOwners(tx: Tx, exceptUserId: string): Promise<number>;

  /**
   * Los roles que existen en el local, de los ids pedidos.
   *
   * Devuelve tambien `templateKey` porque quien asigna necesita las dos cosas a
   * la vez: que el rol exista, y si el conjunto nuevo incluye al Dueno — que es
   * lo que decide si hace falta chequear `last_owner`.
   */
  findRolesByIds(
    tx: Tx,
    roleIds: readonly string[],
  ): Promise<readonly { id: string; templateKey: string | null }[]>;

  /** Las sucursales ACTIVAS que existen en el local, de los ids pedidos. */
  findExistingBranchIds(tx: Tx, branchIds: readonly string[]): Promise<readonly string[]>;
}
