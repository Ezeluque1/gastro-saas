import type { Tx } from '../../../shared/db/index.js';
import { UnauthenticatedError } from '../../../shared/errors/index.js';
import { isPermission, resolveEffectivePermissions } from '../../users/index.js';
import type { Permission, RoleAssignment } from '../../users/index.js';
import type { MeRepository } from '../domain/me.repository.js';

/**
 * Caso de uso: `GET /auth/me`.
 *
 * Es lo PRIMERO que pide el frontend: con esto arma el menu, decide que botones
 * muestra y sabe en que zona horaria interpretar las fechas. Por eso devuelve
 * los permisos efectivos ya resueltos, y no los roles crudos: el frontend no
 * tiene que reimplementar las reglas de alcance.
 *
 * docs/Backend: "Endpoints por modulo" (Autenticacion y sesion).
 */

export interface MeResponse {
  readonly user: {
    readonly id: string;
    readonly login: string;
    readonly name: string;
    readonly email: string | null;
    readonly emailVerified: boolean;
    readonly mustChangePassword: boolean;
  };
  readonly tenant: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly status: string;
    readonly timezone: string;
    readonly businessDayCutoff: string;
  };
  readonly branches: readonly {
    readonly id: string | null;
    readonly name: string | null;
    readonly roleId: string;
    readonly roleName: string;
  }[];
  readonly permissions: {
    /** Valen en todas las sucursales. */
    readonly tenantWide: readonly string[];
    /** Por sucursal, sin repetir los de alcance total. */
    readonly byBranch: Readonly<Record<string, readonly string[]>>;
    readonly isOwner: boolean;
  };
}

export function makeGetMe(me: MeRepository) {
  return async function getMe(tx: Tx, userId: string): Promise<MeResponse> {
    const data = await me.load(tx, userId);

    // La sesion era valida pero el usuario ya no esta. Puede pasar si se lo dio
    // de baja entre dos requests; dar de baja revoca las sesiones, asi que es
    // una carrera corta, pero si llega aca no es un 500.
    if (data === null) throw new UnauthenticatedError();

    const assignments: RoleAssignment[] = data.assignments.map((a) => ({
      branchId: a.branchId,
      roleId: a.roleId,
      roleName: a.roleName,
      templateKey: a.templateKey,
      // Los codigos vienen de la base como texto: se filtran contra el catalogo
      // en codigo, asi un permiso que quedo en una fila vieja y ya no existe no
      // se le concede a nadie.
      permissions: a.permissions.filter((p): p is Permission => isPermission(p)),
    }));

    const effective = resolveEffectivePermissions(assignments);

    return {
      user: data.user,
      tenant: {
        id: data.tenant.id,
        name: data.tenant.name,
        slug: data.tenant.slug,
        status: data.tenant.status,
        timezone: data.settings.timezone,
        businessDayCutoff: data.settings.businessDayCutoff,
      },
      branches: data.assignments.map((a) => ({
        id: a.branchId,
        name: a.branchName,
        roleId: a.roleId,
        roleName: a.roleName,
      })),
      permissions: {
        tenantWide: effective.tenantWide,
        byBranch: effective.byBranch,
        isOwner: effective.isOwner,
      },
    };
  };
}

export type GetMe = ReturnType<typeof makeGetMe>;
