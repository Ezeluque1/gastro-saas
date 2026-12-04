import type { Tx } from '../../../shared/db/index.js';
import { isPermission, type Permission } from '../domain/permissions.js';
import type {
  RoleDetail,
  RoleSummary,
  RolesRepository,
} from '../domain/roles.repository.js';

/**
 * Implementacion de `RolesRepository` con Prisma Client.
 *
 * RLS limita todo al local de la sesion, asi que ninguna consulta filtra por
 * `tenant_id` a mano — ni siquiera las que reciben un id que vino de la URL. Un
 * id de otro local simplemente no aparece, y el caso de uso responde 404.
 */
export class PrismaRolesRepository implements RolesRepository {
  async list(tx: Tx): Promise<readonly RoleSummary[]> {
    const rows = await tx.role.findMany({
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        isSystem: true,
        templateKey: true,
        version: true,
        _count: { select: { userRoles: true, permissions: true } },
      },
    });

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      isSystem: r.isSystem,
      templateKey: r.templateKey,
      version: r.version,
      users: r._count.userRoles,
      permissionCount: r._count.permissions,
    }));
  }

  async findById(tx: Tx, roleId: string): Promise<RoleDetail | null> {
    const row = await tx.role.findFirst({
      where: { id: roleId },
      select: {
        id: true,
        name: true,
        isSystem: true,
        templateKey: true,
        version: true,
        permissions: { select: { permissionCode: true } },
        _count: { select: { userRoles: true } },
      },
    });

    if (row === null) return null;

    return {
      id: row.id,
      name: row.name,
      isSystem: row.isSystem,
      templateKey: row.templateKey,
      version: row.version,
      users: row._count.userRoles,
      permissionCount: row.permissions.length,
      // `permission_code` es texto, asi que la base puede tener un codigo que el
      // catalogo ya no conoce. Se descarta, igual que al autorizar: mostrar un
      // permiso que el servidor no reconoce confundiria al Dueno.
      permissions: row.permissions
        .map((p) => p.permissionCode)
        .filter((code): code is Permission => isPermission(code))
        .sort(),
    };
  }

  async create(tx: Tx, data: { tenantId: string; name: string }): Promise<string> {
    const row = await tx.role.create({
      // Sin `isSystem` ni `templateKey`: un rol que crea el local nunca es de
      // sistema ni tiene clave de plantilla. Los defaults del esquema ya lo
      // dicen, y no pasarlos evita que un cuerpo de request los pueda fijar.
      data: { tenantId: data.tenantId, name: data.name },
      select: { id: true },
    });

    return row.id;
  }

  async rename(
    tx: Tx,
    data: { roleId: string; name: string; version: number },
  ): Promise<{ version: number } | null> {
    const { count } = await tx.role.updateMany({
      where: { id: data.roleId, version: data.version },
      data: { name: data.name, version: { increment: 1 } },
    });

    return count === 0 ? null : { version: data.version + 1 };
  }

  async replacePermissions(
    tx: Tx,
    data: {
      tenantId: string;
      roleId: string;
      permissions: readonly Permission[];
      version: number;
    },
  ): Promise<{ version: number } | null> {
    // La version se sube PRIMERO, condicionada: si no afecta ninguna fila, otra
    // request ya modifico el rol y se corta antes de tocar los permisos.
    //
    // Que quede claro de donde viene la garantia: lo que impide dejar el
    // borrado hecho con una version vieja es la TRANSACCION, no este orden. Se
    // comprobo con una prueba de mutacion — invertir las dos operaciones no
    // rompe ninguna prueba, y no deberia, porque el rollback cubre el caso
    // igual. El orden se deja asi porque leerlo cuesta menos: primero se
    // verifica, despues se modifica.
    const { count } = await tx.role.updateMany({
      where: { id: data.roleId, version: data.version },
      data: { version: { increment: 1 } },
    });

    if (count === 0) return null;

    await tx.rolePermission.deleteMany({ where: { roleId: data.roleId } });

    if (data.permissions.length > 0) {
      await tx.rolePermission.createMany({
        data: data.permissions.map((permissionCode) => ({
          tenantId: data.tenantId,
          roleId: data.roleId,
          permissionCode,
        })),
      });
    }

    return { version: data.version + 1 };
  }

  async remove(tx: Tx, data: { roleId: string; version: number }): Promise<boolean> {
    const { count } = await tx.role.deleteMany({
      where: { id: data.roleId, version: data.version },
    });

    return count > 0;
  }
}
