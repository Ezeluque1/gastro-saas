import type { Tx } from '../../../shared/db/index.js';
import type { Permission, RoleTemplateKey } from '../domain/permissions.js';
import type {
  BranchRoleInput,
  UserDetail,
  UserFilters,
  UserRepository,
  UserSummary,
} from '../domain/user.repository.js';

/**
 * Implementacion de `UserRepository` con Prisma Client.
 *
 * Cliente tipado y no SQL crudo: el documento reserva el SQL crudo para donde
 * hace falta atomicidad, y aca no es el caso. Ademas `@updatedAt` se encarga de
 * `updated_at`, que es NOT NULL y sin default en la base.
 *
 * Sin estado ni dependencias en el constructor: recibe la transaccion por
 * metodo, que es lo que mantiene UNA transaccion por request.
 *
 * Los parametros van anotados a mano. Con un objeto literal tipado como
 * `UserRepository`, TypeScript los inferia del puerto; una clase con
 * `implements` NO recibe ese tipado contextual, y sin las anotaciones quedarian
 * en `any`.
 */
export class PrismaUserRepository implements UserRepository {
  async createRole(
    tx: Tx,
    data: {
      tenantId: string;
      name: string;
      isSystem: boolean;
      templateKey: RoleTemplateKey | null;
    },
  ): Promise<string> {
    const role = await tx.role.create({
      data: {
        tenantId: data.tenantId,
        name: data.name,
        isSystem: data.isSystem,
        templateKey: data.templateKey,
      },
      select: { id: true },
    });

    return role.id;
  }

  async grantPermissions(
    tx: Tx,
    data: { tenantId: string; roleId: string; permissions: readonly Permission[] },
  ): Promise<number> {
    if (data.permissions.length === 0) return 0;

    // createMany en una sola ida a la base, en vez de un insert por permiso.
    const { count } = await tx.rolePermission.createMany({
      data: data.permissions.map((permission) => ({
        tenantId: data.tenantId,
        roleId: data.roleId,
        permissionCode: permission,
      })),
    });

    return count;
  }

  async createUser(
    tx: Tx,
    data: {
      tenantId: string;
      login: string;
      name: string;
      email: string | null;
      activationTokenHash: string | null;
      activationExpiresAt: Date | null;
    },
  ): Promise<string> {
    // passwordHash queda nulo: el usuario elige su clave al activar la cuenta,
    // asi el administrador que da de alta el local nunca la conoce.
    const user = await tx.user.create({
      data: {
        tenantId: data.tenantId,
        login: data.login,
        name: data.name,
        email: data.email,
        activationTokenHash: data.activationTokenHash,
        activationExpiresAt: data.activationExpiresAt,
      },
      select: { id: true },
    });

    return user.id;
  }

  async assignRole(
    tx: Tx,
    data: { tenantId: string; userId: string; branchId: string | null; roleId: string },
  ): Promise<void> {
    await tx.userBranchRole.create({
      data: {
        tenantId: data.tenantId,
        userId: data.userId,
        branchId: data.branchId,
        roleId: data.roleId,
      },
      select: { id: true },
    });
  }
  /* ---------------------------------------------------------------------- */
  /* Administracion de usuarios (fase 2.3)                                  */
  /* ---------------------------------------------------------------------- */

  async list(tx: Tx, filters: UserFilters): Promise<readonly UserSummary[]> {
    const rows = await tx.user.findMany({
      where: {
        ...(filters.active === undefined ? {} : { active: filters.active }),
        // `q` busca en login y nombre, sin distinguir mayusculas: el Encargado
        // escribe "beto" y espera encontrar a "Beto".
        ...(filters.q === undefined
          ? {}
          : {
              OR: [
                { login: { contains: filters.q, mode: 'insensitive' as const } },
                { name: { contains: filters.q, mode: 'insensitive' as const } },
              ],
            }),
        // Los filtros por rol y por sucursal se aplican sobre las asignaciones.
        // `some` y no `every`: alcanza con que UNA asignacion coincida.
        ...(filters.roleId === undefined && filters.branchId === undefined
          ? {}
          : {
              branchRoles: {
                some: {
                  ...(filters.roleId === undefined ? {} : { roleId: filters.roleId }),
                  ...(filters.branchId === undefined
                    ? {}
                    : { branchId: filters.branchId }),
                },
              },
            }),
      },
      // Los activos primero: es la lista con la que se trabaja. Los dados de
      // baja quedan al final, visibles pero sin estorbar.
      orderBy: [{ active: 'desc' }, { name: 'asc' }],
      select: USER_FIELDS,
    });

    return rows.map(toSummary);
  }

  async findDetailById(tx: Tx, userId: string): Promise<UserDetail | null> {
    const row = await tx.user.findFirst({
      where: { id: userId },
      select: {
        ...USER_FIELDS,
        branchRoles: {
          select: {
            branchId: true,
            branch: { select: { name: true } },
            role: { select: { id: true, name: true, templateKey: true } },
          },
        },
      },
    });

    if (row === null) return null;

    return {
      ...toSummary(row),
      branchRoles: row.branchRoles.map((br) => ({
        branchId: br.branchId,
        roleId: br.role.id,
        branchName: br.branch?.name ?? null,
        roleName: br.role.name,
        templateKey: br.role.templateKey,
      })),
    };
  }

  async createWithRoles(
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
  ): Promise<string> {
    const user = await tx.user.create({
      data: {
        tenantId: data.tenantId,
        login: data.login,
        name: data.name,
        email: data.email,
        passwordHash: data.passwordHash,
        passwordExpiresAt: data.passwordExpiresAt,
        // Arranca obligado a cambiarla: es lo que hace que, si alguien uso la
        // clave temporal antes que el empleado, el empleado se de cuenta.
        mustChangePassword: true,
        // `email_verified_at` queda NULO a proposito. El email lo escribio el
        // Dueno; nadie comprobo que exista ni que sea de esta persona, y la
        // recuperacion por codigo exige email verificado.
      },
      select: { id: true },
    });

    await tx.userBranchRole.createMany({
      data: data.branchRoles.map((br) => ({
        tenantId: data.tenantId,
        userId: user.id,
        branchId: br.branchId,
        roleId: br.roleId,
      })),
    });

    return user.id;
  }

  async updateProfile(
    tx: Tx,
    data: { userId: string; name: string; email: string | null; version: number },
  ): Promise<{ version: number } | null> {
    const { count } = await tx.user.updateMany({
      where: { id: data.userId, version: data.version },
      data: { name: data.name, email: data.email, version: { increment: 1 } },
    });

    return count === 0 ? null : { version: data.version + 1 };
  }

  async replaceBranchRoles(
    tx: Tx,
    data: {
      tenantId: string;
      userId: string;
      branchRoles: readonly BranchRoleInput[];
      version: number;
    },
  ): Promise<{ version: number } | null> {
    const { count } = await tx.user.updateMany({
      where: { id: data.userId, version: data.version },
      data: { version: { increment: 1 } },
    });

    if (count === 0) return null;

    await tx.userBranchRole.deleteMany({ where: { userId: data.userId } });

    if (data.branchRoles.length > 0) {
      await tx.userBranchRole.createMany({
        data: data.branchRoles.map((br) => ({
          tenantId: data.tenantId,
          userId: data.userId,
          branchId: br.branchId,
          roleId: br.roleId,
        })),
      });
    }

    return { version: data.version + 1 };
  }

  async deactivate(
    tx: Tx,
    data: { userId: string; version: number },
  ): Promise<{ version: number } | null> {
    // Solo `active`. `deleted_at` NO se toca: queda reservado para un borrado
    // real (anonimizar a pedido del titular). Usarlo aca esconderia al usuario
    // de `GET /users?active=false`, que es justo la pantalla donde el Dueno
    // tiene que poder ver a quien dio de baja.
    const { count } = await tx.user.updateMany({
      where: { id: data.userId, version: data.version },
      data: { active: false, version: { increment: 1 } },
    });

    return count === 0 ? null : { version: data.version + 1 };
  }

  async reactivate(
    tx: Tx,
    data: { userId: string; version: number },
  ): Promise<{ version: number } | null> {
    const { count } = await tx.user.updateMany({
      // `deletedAt: null` ademas de la version: un usuario con borrado real no
      // se reactiva por esta via. Hoy nada lo escribe, pero la condicion evita
      // que el dia que exista haya que acordarse de volver aca.
      where: { id: data.userId, version: data.version, deletedAt: null },
      data: { active: true, version: { increment: 1 } },
    });

    return count === 0 ? null : { version: data.version + 1 };
  }

  async setTemporaryPassword(
    tx: Tx,
    data: { userId: string; passwordHash: string; passwordExpiresAt: Date },
  ): Promise<void> {
    await tx.user.update({
      where: { id: data.userId },
      data: {
        passwordHash: data.passwordHash,
        passwordExpiresAt: data.passwordExpiresAt,
        mustChangePassword: true,
      },
    });
  }

  async countOtherActiveOwners(tx: Tx, exceptUserId: string): Promise<number> {
    return tx.user.count({
      where: {
        id: { not: exceptUserId },
        active: true,
        deletedAt: null,
        branchRoles: { some: { role: { templateKey: 'owner' } } },
      },
    });
  }

  async findRolesByIds(
    tx: Tx,
    roleIds: readonly string[],
  ): Promise<readonly { id: string; templateKey: string | null }[]> {
    return tx.role.findMany({
      where: { id: { in: [...roleIds] } },
      select: { id: true, templateKey: true },
    });
  }

  async findExistingBranchIds(
    tx: Tx,
    branchIds: readonly string[],
  ): Promise<readonly string[]> {
    const rows = await tx.branch.findMany({
      // Solo las ACTIVAS: asignar a alguien a una sucursal dada de baja crea un
      // usuario que no puede trabajar en ningun lado.
      where: { id: { in: [...branchIds] }, active: true },
      select: { id: true },
    });

    return rows.map((r) => r.id);
  }
}

/** Columnas que componen un `UserSummary`. Se reusan en el listado y el detalle. */
const USER_FIELDS = {
  id: true,
  login: true,
  name: true,
  email: true,
  emailVerifiedAt: true,
  active: true,
  mustChangePassword: true,
  passwordExpiresAt: true,
  version: true,
  createdAt: true,
} as const;

interface UserRow {
  id: string;
  login: string;
  name: string;
  email: string | null;
  emailVerifiedAt: Date | null;
  active: boolean;
  mustChangePassword: boolean;
  passwordExpiresAt: Date | null;
  version: number;
  createdAt: Date;
}

function toSummary(row: UserRow): UserSummary {
  return {
    id: row.id,
    login: row.login,
    name: row.name,
    email: row.email,
    // Se expone el booleano y no la fecha: al frontend le alcanza para decidir
    // si ofrece la recuperacion por email.
    emailVerified: row.emailVerifiedAt !== null,
    active: row.active,
    mustChangePassword: row.mustChangePassword,
    passwordExpiresAt: row.passwordExpiresAt,
    version: row.version,
    createdAt: row.createdAt,
  };
}
