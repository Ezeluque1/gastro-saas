import { isUniqueViolation, type Tx } from '../../../shared/db/index.js';
import {
  AlreadyExistsError,
  NotFoundError,
  VersionConflictError,
} from '../../../shared/errors/index.js';
import type { AuditService } from '../../audit/index.js';
import type { Permission } from '../domain/permissions.js';
import type {
  RoleDetail,
  RoleSummary,
  RolesRepository,
} from '../domain/roles.repository.js';
import {
  canDelete,
  canEditPermissions,
  roleInUseError,
  systemRoleLockedError,
} from '../domain/roles.js';

/**
 * Casos de uso de los roles.
 *
 * Tres cosas que se repiten en todos los metodos de escritura, y conviene leer
 * una vez:
 *
 *  1. **Un rol que no existe y uno de otro local son el mismo 404.** Las
 *     consultas no filtran por `tenant_id`: RLS ya esconde las filas ajenas, asi
 *     que el id de otro local no aparece y sale el mismo error que un id
 *     inventado. No se puede averiguar que roles existen en otros locales.
 *  2. **El 409 sale del UPDATE, no de una lectura previa.** La version va en el
 *     `WHERE`; si no afecta ninguna fila, se vuelve a leer el rol solo para
 *     informar la version actual.
 *  3. **La auditoria se escribe en la MISMA transaccion.** El cambio y su rastro
 *     se confirman juntos o no pasa ninguno.
 *
 * docs/Backend: "Endpoints por modulo" (Usuarios y roles) y "Control de
 * ediciones simultaneas".
 */

const ENTITY = 'roles';

export class RolesService {
  constructor(
    private readonly repo: RolesRepository,
    private readonly audit: AuditService,
  ) {}

  list(tx: Tx): Promise<readonly RoleSummary[]> {
    return this.repo.list(tx);
  }

  async get(tx: Tx, roleId: string): Promise<RoleDetail> {
    return this.require(tx, roleId);
  }

  async create(
    tx: Tx,
    data: { tenantId: string; userId: string; name: string },
  ): Promise<RoleDetail> {
    let roleId: string;

    try {
      roleId = await this.repo.create(tx, { tenantId: data.tenantId, name: data.name });
    } catch (error) {
      // El nombre es unico por local. Se intenta y se interpreta el error en vez
      // de consultar antes: un chequeo previo deja una ventana entre la lectura
      // y la escritura.
      if (isUniqueViolation(error)) throw nombreRepetido();
      throw error;
    }

    const role = await this.require(tx, roleId);

    await this.audit.record(tx, data.tenantId, {
      userId: data.userId,
      entity: ENTITY,
      entityId: roleId,
      action: 'created',
      after: { name: role.name },
    });

    return role;
  }

  async rename(
    tx: Tx,
    data: {
      tenantId: string;
      userId: string;
      roleId: string;
      name: string;
      version: number;
    },
  ): Promise<RoleDetail> {
    // Se lee antes para poder auditar el nombre anterior y para distinguir un
    // 404 de un 409: sin esto, un id inexistente y una version vieja darian el
    // mismo "no afecto ninguna fila".
    const antes = await this.require(tx, data.roleId);

    // Renombrar un rol de sistema esta PERMITIDO: para eso existe
    // `template_key`. Ver `canRename` en domain/roles.ts.
    let renamed: { version: number } | null;

    try {
      renamed = await this.repo.rename(tx, {
        roleId: data.roleId,
        name: data.name,
        version: data.version,
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw nombreRepetido();
      throw error;
    }

    if (renamed === null) throw new VersionConflictError(antes.version);

    await this.audit.record(tx, data.tenantId, {
      userId: data.userId,
      entity: ENTITY,
      entityId: data.roleId,
      action: 'renamed',
      before: { name: antes.name },
      after: { name: data.name },
    });

    return this.require(tx, data.roleId);
  }

  async replacePermissions(
    tx: Tx,
    data: {
      tenantId: string;
      userId: string;
      roleId: string;
      permissions: readonly Permission[];
      version: number;
    },
  ): Promise<RoleDetail> {
    const antes = await this.require(tx, data.roleId);

    if (!canEditPermissions(antes)) {
      throw systemRoleLockedError(
        'Los permisos del Dueno se calculan en el codigo y no se editan: siempre tiene todos.',
      );
    }

    const updated = await this.repo.replacePermissions(tx, {
      tenantId: data.tenantId,
      roleId: data.roleId,
      permissions: data.permissions,
      version: data.version,
    });

    if (updated === null) throw new VersionConflictError(antes.version);

    await this.audit.record(tx, data.tenantId, {
      userId: data.userId,
      entity: ENTITY,
      entityId: data.roleId,
      action: 'permissions_replaced',
      // El conjunto entero antes y despues, no el delta: es lo que permite
      // reconstruir que podia hacer un rol en una fecha dada, que es la pregunta
      // que se le hace a la auditoria.
      before: { permissions: antes.permissions },
      after: { permissions: [...data.permissions].sort() },
    });

    return this.require(tx, data.roleId);
  }

  async remove(
    tx: Tx,
    data: { tenantId: string; userId: string; roleId: string; version: number },
  ): Promise<void> {
    const antes = await this.require(tx, data.roleId);

    if (!canDelete(antes)) {
      throw systemRoleLockedError(
        'Los cuatro roles base no se borran: el codigo los busca por su clave de plantilla.',
      );
    }

    if (antes.users > 0) throw roleInUseError(antes.users);

    // La auditoria va ANTES del DELETE: `audit_log.user_id` referencia a
    // `users`, no a `roles`, asi que la entrada sobrevive al borrado del rol —
    // que es justamente para lo que sirve.
    await this.audit.record(tx, data.tenantId, {
      userId: data.userId,
      entity: ENTITY,
      entityId: data.roleId,
      action: 'deleted',
      before: { name: antes.name, permissions: antes.permissions },
    });

    if (!(await this.repo.remove(tx, { roleId: data.roleId, version: data.version }))) {
      throw new VersionConflictError(antes.version);
    }
  }

  /** El rol, o 404. */
  private async require(tx: Tx, roleId: string): Promise<RoleDetail> {
    const role = await this.repo.findById(tx, roleId);

    if (role === null) throw new NotFoundError('El rol no existe.');

    return role;
  }
}

function nombreRepetido(): AlreadyExistsError {
  return new AlreadyExistsError('Ya existe un rol con ese nombre en el local.');
}
