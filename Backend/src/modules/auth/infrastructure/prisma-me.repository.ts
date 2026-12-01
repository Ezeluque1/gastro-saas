import type { Tx } from '../../../shared/db/index.js';
import type { MeData, MeRepository } from '../domain/me.repository.js';

/**
 * Implementacion de `MeRepository` con Prisma Client.
 *
 * Trae todo en dos consultas: el usuario con sus asignaciones y permisos, y la
 * configuracion del local. Se podria hacer en una sola con un join a mano, pero
 * `/auth/me` corre una vez por carga de pantalla y no vale perder la claridad.
 *
 * RLS ya limita todo al local de la sesion, asi que ninguna consulta filtra por
 * tenant_id a mano. Si manana ese filtro se olvidara, la base igual no deja
 * ver datos de otro local.
 */
export class PrismaMeRepository implements MeRepository {
  async load(tx: Tx, userId: string): Promise<MeData | null> {
    const user = await tx.user.findFirst({
      where: { id: userId, deletedAt: null, active: true },
      select: {
        id: true,
        login: true,
        name: true,
        email: true,
        emailVerifiedAt: true,
        mustChangePassword: true,
        tenant: { select: { id: true, name: true, slug: true, status: true } },
        branchRoles: {
          select: {
            branchId: true,
            branch: { select: { name: true } },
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

    if (user === null) return null;

    const settings = await tx.tenantSettings.findFirst({
      select: { timezone: true, businessDayCutoff: true },
    });

    return {
      user: {
        id: user.id,
        login: user.login,
        name: user.name,
        email: user.email,
        emailVerified: user.emailVerifiedAt !== null,
        mustChangePassword: user.mustChangePassword,
      },
      tenant: user.tenant,
      settings: {
        // Si faltara la fila de configuracion el local estaria roto, pero
        // `/auth/me` no es el lugar para enterarse: se cae a los valores por
        // defecto para que el frontend pueda al menos mostrar algo.
        timezone: settings?.timezone ?? 'America/Argentina/Buenos_Aires',
        businessDayCutoff: settings?.businessDayCutoff ?? '05:00',
      },
      assignments: user.branchRoles.map((br) => ({
        branchId: br.branchId,
        branchName: br.branch?.name ?? null,
        roleId: br.role.id,
        roleName: br.role.name,
        templateKey: br.role.templateKey,
        permissions: br.role.permissions.map((p) => p.permissionCode),
      })),
    };
  }
}
