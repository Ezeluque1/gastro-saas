import { hashPassword } from '../../../shared/crypto/index.js';
import { isUniqueViolation, type Tx } from '../../../shared/db/index.js';
import {
  AlreadyExistsError,
  NotFoundError,
  ValidationError,
  VersionConflictError,
} from '../../../shared/errors/index.js';
import type { AuditService } from '../../audit/index.js';
import type { EffectivePermissions } from '../domain/effective-permissions.js';
import type {
  BranchRoleInput,
  UserDetail,
  UserFilters,
  UserRepository,
  UserSummary,
} from '../domain/user.repository.js';
import {
  canResetPasswordOf,
  cannotResetError,
  lastOwnerError,
  wouldLeaveNoOwner,
} from '../domain/user-rules.js';
import {
  generateTemporaryPassword,
  temporaryPasswordExpiresAt,
} from '../domain/temporary-password.js';

/**
 * Casos de uso de las cuentas de usuario del local.
 *
 * Se llama "cuentas" y no "usuarios" para no confundirlo con `UsersService`,
 * que es el que usa `create_tenant` para dejar armado un local nuevo. Los
 * endpoints siguen siendo `/users`.
 *
 * Lo que se repite en todos los metodos y conviene leer una vez:
 *
 *  1. **Un usuario que no existe y uno de otro local son el mismo 404**, porque
 *     RLS esconde las filas ajenas y las consultas no filtran por `tenant_id`.
 *  2. **El 409 sale del UPDATE**, con la version en el `WHERE`.
 *  3. **La auditoria va en la misma transaccion** que el cambio.
 *  4. **Toda clave temporal se devuelve UNA vez** y solo queda su hash.
 *
 * docs/Backend: "Endpoints por modulo" (Usuarios y roles) y "Recuperacion de
 * contrasena y cierre de sesiones".
 */

const ENTITY = 'users';

/** Lo que se devuelve al crear o restablecer: la clave se muestra una sola vez. */
export interface TemporaryPasswordIssued {
  readonly user: UserDetail;
  /**
   * En claro. Es la unica vez que existe fuera del hash, asi que el frontend
   * tiene que mostrarla y no guardarla.
   */
  readonly temporaryPassword: string;
  readonly expiresAt: Date;
}

/** Quien hace la operacion, ya autenticado y con sus permisos resueltos. */
export interface Actor {
  readonly userId: string;
  readonly permissions: EffectivePermissions;
}

export class AccountsService {
  constructor(
    private readonly repo: UserRepository,
    private readonly audit: AuditService,
    /** Cierra todas las sesiones de un usuario. La inyecta `auth`. */
    private readonly revokeAllSessionsOf: (tx: Tx, userId: string) => Promise<number>,
    /**
     * Permisos efectivos de CUALQUIER usuario del local.
     *
     * Hace falta para decidir si el destino de un restablecimiento es
     * administrador aunque su rol no sea el de Dueno. Es la misma funcion que
     * usa el envoltorio de permisos, asi que la regla vive en un solo lugar.
     */
    private readonly loadPermissions: (
      tx: Tx,
      userId: string,
    ) => Promise<EffectivePermissions>,
  ) {}

  list(tx: Tx, filters: UserFilters): Promise<readonly UserSummary[]> {
    return this.repo.list(tx, filters);
  }

  get(tx: Tx, userId: string): Promise<UserDetail> {
    return this.require(tx, userId);
  }

  async create(
    tx: Tx,
    tenantId: string,
    actor: Actor,
    data: {
      login: string;
      name: string;
      email: string | null;
      branchRoles: readonly BranchRoleInput[];
    },
  ): Promise<TemporaryPasswordIssued> {
    await this.validateBranchRoles(tx, data.branchRoles);

    const temporaryPassword = generateTemporaryPassword();
    const expiresAt = temporaryPasswordExpiresAt();

    let userId: string;

    try {
      userId = await this.repo.createWithRoles(tx, {
        tenantId,
        login: data.login,
        name: data.name,
        email: data.email,
        passwordHash: await hashPassword(temporaryPassword),
        passwordExpiresAt: expiresAt,
        branchRoles: data.branchRoles,
      });
    } catch (error) {
      // El login es unico por local. Se intenta y se interpreta el error en vez
      // de consultar antes, que dejaria una ventana entre la lectura y la
      // escritura.
      if (isUniqueViolation(error)) {
        throw new AlreadyExistsError('Ya existe un usuario con ese nombre de ingreso.');
      }
      throw error;
    }

    const user = await this.require(tx, userId);

    await this.audit.record(tx, tenantId, {
      userId: actor.userId,
      entity: ENTITY,
      entityId: userId,
      action: 'created',
      // La clave temporal NO va en la auditoria. `redactSensitive` la taparia de
      // todos modos, pero tampoco se arma el objeto con ella.
      after: {
        login: user.login,
        name: user.name,
        email: user.email,
        branchRoles: data.branchRoles,
      },
    });

    return { user, temporaryPassword, expiresAt };
  }

  async updateProfile(
    tx: Tx,
    tenantId: string,
    actor: Actor,
    data: { userId: string; name: string; email: string | null; version: number },
  ): Promise<UserDetail> {
    const antes = await this.require(tx, data.userId);

    let updated: { version: number } | null;

    try {
      updated = await this.repo.updateProfile(tx, data);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AlreadyExistsError('Ese email ya esta usado en el local.');
      }
      throw error;
    }

    if (updated === null) throw new VersionConflictError(antes.version);

    // Cambiar el email NO lo deja verificado, y si ya lo estaba, deja de
    // estarlo... o deberia. Hoy no se toca `email_verified_at`: el flujo de
    // cambio de email con confirmacion es Fase 8, y esta anotado como pendiente.
    await this.audit.record(tx, tenantId, {
      userId: actor.userId,
      entity: ENTITY,
      entityId: data.userId,
      action: 'updated',
      before: { name: antes.name, email: antes.email },
      after: { name: data.name, email: data.email },
    });

    return this.require(tx, data.userId);
  }

  async replaceBranchRoles(
    tx: Tx,
    tenantId: string,
    actor: Actor,
    data: {
      userId: string;
      branchRoles: readonly BranchRoleInput[];
      version: number;
    },
  ): Promise<UserDetail> {
    const antes = await this.require(tx, data.userId);

    const roles = await this.validateBranchRoles(tx, data.branchRoles);

    // Quitarle el rol al unico Dueno tiene el mismo efecto que darlo de baja: el
    // local se queda sin nadie que pueda administrarlo. Se mira el conjunto
    // NUEVO: si sigue incluyendo al Dueno, no hay nada que proteger.
    const seguiraSiendoDueno = data.branchRoles.some(
      (br) => roles.get(br.roleId) === 'owner',
    );

    if (eraDueno(antes) && !seguiraSiendoDueno) {
      await this.requireAnotherOwner(tx, data.userId);
    }

    const updated = await this.repo.replaceBranchRoles(tx, {
      tenantId,
      userId: data.userId,
      branchRoles: data.branchRoles,
      version: data.version,
    });

    if (updated === null) throw new VersionConflictError(antes.version);

    await this.audit.record(tx, tenantId, {
      userId: actor.userId,
      entity: ENTITY,
      entityId: data.userId,
      action: 'branch_roles_replaced',
      // El conjunto entero antes y despues: es lo que permite reconstruir que
      // podia hacer alguien en una fecha dada.
      before: {
        branchRoles: antes.branchRoles.map((br) => ({
          branchId: br.branchId,
          roleId: br.roleId,
        })),
      },
      after: { branchRoles: data.branchRoles },
    });

    return this.require(tx, data.userId);
  }

  async deactivate(
    tx: Tx,
    tenantId: string,
    actor: Actor,
    data: { userId: string; version: number },
  ): Promise<void> {
    const antes = await this.require(tx, data.userId);

    if (eraDueno(antes)) await this.requireAnotherOwner(tx, data.userId);

    const updated = await this.repo.deactivate(tx, data);

    if (updated === null) throw new VersionConflictError(antes.version);

    // El documento pide explicitamente "cierra sus sesiones".
    //
    // Y conviene saber que NO es lo que bloquea el acceso ya mismo: un usuario
    // inactivo tampoco pasa `/auth/me`, porque esa consulta filtra por `active`.
    // Lo que agrega revocar es que las filas queden cerradas, de modo que una
    // reactivacion futura no reviva sesiones viejas que nadie recuerda.
    const cerradas = await this.revokeAllSessionsOf(tx, data.userId);

    await this.audit.record(tx, tenantId, {
      userId: actor.userId,
      entity: ENTITY,
      entityId: data.userId,
      action: 'deactivated',
      before: { active: true },
      after: { active: false, sesionesCerradas: cerradas },
    });
  }

  async reactivate(
    tx: Tx,
    tenantId: string,
    actor: Actor,
    data: { userId: string; version: number },
  ): Promise<UserDetail> {
    const antes = await this.require(tx, data.userId);

    // Reactivar a alguien que ya esta activo no es un error del cliente ni algo
    // que haya que informar como conflicto: el estado pedido es el estado
    // actual. Se responde el usuario tal como esta, sin auditar nada, para que
    // dos clics seguidos no dejen dos entradas iguales en el historial.
    if (antes.active) return antes;

    const updated = await this.repo.reactivate(tx, data);

    if (updated === null) throw new VersionConflictError(antes.version);

    await this.audit.record(tx, tenantId, {
      userId: actor.userId,
      entity: ENTITY,
      entityId: data.userId,
      action: 'reactivated',
      before: { active: false },
      after: { active: true },
    });

    return this.require(tx, data.userId);
  }

  async resetPassword(
    tx: Tx,
    tenantId: string,
    actor: Actor,
    userId: string,
  ): Promise<TemporaryPasswordIssued> {
    const target = await this.require(tx, userId);

    // Quien restablece una clave la ve, asi que puede entrar como esa persona.
    // Por eso esto es una regla de seguridad y no una cortesia.
    const permitido = canResetPasswordOf(
      {
        templateKeys: actor.permissions.templateKeys,
        isOwner: actor.permissions.isOwner,
      },
      {
        templateKeys: target.branchRoles
          .map((br) => br.templateKey)
          .filter((key): key is string => key !== null),
        tenantWidePermissions: (await this.loadPermissions(tx, userId)).tenantWide,
      },
    );

    if (!permitido) {
      throw cannotResetError(
        'Solo un Dueno puede restablecer la clave de un usuario con tu mismo rol o uno superior.',
      );
    }

    const temporaryPassword = generateTemporaryPassword();
    const expiresAt = temporaryPasswordExpiresAt();

    await this.repo.setTemporaryPassword(tx, {
      userId,
      passwordHash: await hashPassword(temporaryPassword),
      passwordExpiresAt: expiresAt,
    });

    // Se cierran las sesiones porque la clave vieja ya no vale: dejarlas
    // abiertas haria que restablecer la clave no eche a quien la estaba usando,
    // que es justo el motivo mas comun para restablecerla.
    const cerradas = await this.revokeAllSessionsOf(tx, userId);

    await this.audit.record(tx, tenantId, {
      userId: actor.userId,
      entity: ENTITY,
      entityId: userId,
      action: 'password_reset',
      after: { sesionesCerradas: cerradas },
    });

    return { user: await this.require(tx, userId), temporaryPassword, expiresAt };
  }

  async revokeSessions(
    tx: Tx,
    tenantId: string,
    actor: Actor,
    userId: string,
  ): Promise<void> {
    await this.require(tx, userId);

    const cerradas = await this.revokeAllSessionsOf(tx, userId);

    await this.audit.record(tx, tenantId, {
      userId: actor.userId,
      entity: ENTITY,
      entityId: userId,
      action: 'sessions_revoked',
      after: { sesionesCerradas: cerradas },
    });
  }

  /* ------------------------------------------------------------------------ */

  private async require(tx: Tx, userId: string): Promise<UserDetail> {
    const user = await this.repo.findDetailById(tx, userId);

    if (user === null) throw new NotFoundError('El usuario no existe.');

    return user;
  }

  /**
   * Comprueba que los roles y las sucursales existan EN ESTE LOCAL.
   *
   * Sin esto, un id de otro local pasaria la validacion de formato y la
   * asignacion fallaria contra la clave foranea con un 500. Y como RLS esconde
   * las filas ajenas, "no existe en este local" es lo mismo que "no existe".
   */
  private async validateBranchRoles(
    tx: Tx,
    branchRoles: readonly BranchRoleInput[],
  ): Promise<Map<string, string | null>> {
    const roleIds = [...new Set(branchRoles.map((br) => br.roleId))];
    const branchIds = [
      ...new Set(
        branchRoles.map((br) => br.branchId).filter((id): id is string => id !== null),
      ),
    ];

    const encontrados = await this.repo.findRolesByIds(tx, roleIds);
    const porId = new Map(encontrados.map((r) => [r.id, r.templateKey]));
    const faltantes = roleIds.filter((id) => !porId.has(id));

    if (faltantes.length > 0) {
      throw new ValidationError([
        {
          code: 'not_found',
          detail: `El rol ${faltantes.join(', ')} no existe en el local.`,
          pointer: '/branchRoles',
        },
      ]);
    }

    if (branchIds.length === 0) return porId;

    const sucursales = new Set(await this.repo.findExistingBranchIds(tx, branchIds));
    const sinSucursal = branchIds.filter((id) => !sucursales.has(id));

    if (sinSucursal.length > 0) {
      throw new ValidationError([
        {
          code: 'not_found',
          detail: `La sucursal ${sinSucursal.join(', ')} no existe o esta dada de baja.`,
          pointer: '/branchRoles',
        },
      ]);
    }

    return porId;
  }

  /** 422 `last_owner` si el usuario indicado es el unico Dueno activo. */
  private async requireAnotherOwner(tx: Tx, userId: string): Promise<void> {
    const otros = await this.repo.countOtherActiveOwners(tx, userId);

    if (wouldLeaveNoOwner(otros)) throw lastOwnerError();
  }
}

/** Si el usuario tiene hoy el rol de Dueno. */
function eraDueno(user: UserDetail): boolean {
  return user.branchRoles.some((br) => br.templateKey === 'owner');
}
