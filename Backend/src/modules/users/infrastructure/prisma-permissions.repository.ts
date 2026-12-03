import type { Tx } from '../../../shared/db/index.js';
import type { RoleAssignment } from '../domain/effective-permissions.js';
import type { PermissionsRepository } from '../domain/permissions.repository.js';
import { isPermission, type Permission } from '../domain/permissions.js';

/**
 * Implementacion de `PermissionsRepository` con Prisma Client.
 *
 * Una sola consulta por request protegida. RLS ya limita todo al local de la
 * sesion, asi que no se filtra por `tenant_id` a mano.
 *
 * Solo trae las asignaciones de un usuario ACTIVO: dar de baja a alguien le
 * cierra las sesiones, pero si quedara una viva, no tener asignaciones deja
 * cualquier permiso en falso.
 */
export class PrismaPermissionsRepository implements PermissionsRepository {
  async loadAssignments(tx: Tx, userId: string): Promise<readonly RoleAssignment[]> {
    const user = await tx.user.findFirst({
      where: { id: userId, deletedAt: null, active: true },
      select: {
        branchRoles: {
          select: {
            branchId: true,
            role: {
              select: {
                id: true,
                name: true,
                templateKey: true,
                permissions: { select: { permissionCode: true } },
              },
            },
          },
        },
      },
    });

    if (user === null) return [];

    return user.branchRoles.map((br) => ({
      branchId: br.branchId,
      roleId: br.role.id,
      roleName: br.role.name,
      templateKey: br.role.templateKey,
      // `permission_code` es texto, asi que la base puede tener un codigo que
      // el catalogo ya no conoce (un permiso retirado, una fila vieja). Se
      // descarta: conceder algo que el codigo no declara seria peor.
      permissions: br.role.permissions
        .map((p) => p.permissionCode)
        .filter((code): code is Permission => isPermission(code)),
    }));
  }
}
