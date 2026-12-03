import {
  ALL_PERMISSIONS,
  TENANT_WIDE_PERMISSIONS,
  type Permission,
} from './permissions.js';

/**
 * Permisos efectivos de un usuario, por sucursal.
 *
 * Es una regla pura y va en `domain/`: dadas las asignaciones de rol del
 * usuario, calcula que puede hacer y donde. La fase 2 construye el middleware
 * `puede()` sobre esto; la 1.3 lo usa solo para responder `GET /auth/me`.
 *
 * docs/Backend: "Autorizacion" y "Permisos por defecto de cada rol" (Alcance).
 */

/** Una asignacion de rol, tal como sale de `user_branch_roles`. */
export interface RoleAssignment {
  /** `null` significa "el mismo rol en todas las sucursales". */
  readonly branchId: string | null;
  readonly roleId: string;
  readonly roleName: string;
  /** `owner` en el rol de Dueno; `null` en un rol que creo el local. */
  readonly templateKey: string | null;
  /** Permisos guardados en `role_permissions`. Vacio en el Dueno. */
  readonly permissions: readonly Permission[];
}

export interface EffectivePermissions {
  /** Permisos que valen en TODAS las sucursales (asignacion de alcance total). */
  readonly tenantWide: readonly Permission[];
  /** Permisos por sucursal. No incluye los de alcance total. */
  readonly byBranch: Readonly<Record<string, readonly Permission[]>>;
  /** Si el usuario tiene el rol de Dueno. */
  readonly isOwner: boolean;
  /**
   * Claves de plantilla de los roles asignados, sin repetir y ordenadas.
   * `owner`, `manager`, `cashier`, `courier`; los roles que creo el local no
   * aportan ninguna.
   *
   * Hacen falta para las reglas que miran el ROL y no un permiso: con el local
   * suspendido solo el Dueno y el Encargado pueden leer, y nadie restablece la
   * clave de un usuario de rol igual o superior.
   */
  readonly templateKeys: readonly string[];
}

/**
 * Calcula los permisos efectivos.
 *
 * Dos reglas del documento que no son obvias:
 *
 *  1. **El Dueno tiene todos los permisos por calculo**, no por filas en
 *     `role_permissions`. Asi un permiso nuevo del catalogo le llega solo, sin
 *     migrar datos y sin riesgo de que un local quede con un Dueno al que le
 *     falta algo.
 *
 *  2. **Los permisos de alcance total** (precios, usuarios, roles,
 *     configuracion, exportar) solo valen con una asignacion de `branchId`
 *     nulo. El precio y la configuracion son unicos para el local, asi que un
 *     Encargado de una sucursal no puede cambiar lo que ven las demas — aunque
 *     su rol tenga el permiso.
 */
export function resolveEffectivePermissions(
  assignments: readonly RoleAssignment[],
): EffectivePermissions {
  const isOwner = assignments.some((a) => a.templateKey === 'owner');

  const templateKeys = [
    ...new Set(
      assignments.map((a) => a.templateKey).filter((key): key is string => key !== null),
    ),
  ].sort();

  if (isOwner) {
    // Todos los permisos, con alcance total. No se mira role_permissions.
    return { tenantWide: ALL_PERMISSIONS, byBranch: {}, isOwner: true, templateKeys };
  }

  const tenantWide = new Set<Permission>();
  const byBranch = new Map<string, Set<Permission>>();

  for (const assignment of assignments) {
    if (assignment.branchId === null) {
      // Alcance total: todo lo que trae el rol vale en todo el local.
      for (const permission of assignment.permissions) tenantWide.add(permission);
      continue;
    }

    const set = byBranch.get(assignment.branchId) ?? new Set<Permission>();

    for (const permission of assignment.permissions) {
      // Aca esta la regla 2: un permiso de alcance total asignado por sucursal
      // NO se concede. Se descarta en silencio, no es un error de datos: la
      // plantilla del Encargado no los trae, pero el Dueno puede editar roles.
      if (TENANT_WIDE_PERMISSIONS.includes(permission)) continue;
      set.add(permission);
    }

    byBranch.set(assignment.branchId, set);
  }

  return {
    tenantWide: [...tenantWide].sort(),
    byBranch: Object.fromEntries(
      [...byBranch].map(([branchId, set]) => [branchId, [...set].sort()]),
    ),
    isOwner: false,
    templateKeys,
  };
}

/**
 * Roles que siguen entrando con el local suspendido.
 *
 * Son claves de plantilla y no permisos a proposito: la suspension es una
 * decision comercial sobre QUIEN puede seguir operando, no sobre que sabe hacer
 * cada uno. Un rol que el Dueno cree con todos los permisos tampoco entra.
 */
const ROLES_WITH_SUSPENDED_ACCESS: readonly string[] = ['owner', 'manager'];

/**
 * Si el usuario puede seguir usando el local estando suspendido.
 *
 * Solo el Dueno y el Encargado, que es la otra mitad de la regla: el guard de
 * escrituras (`shared/http/tenant-write-guard.ts`) ya frena los cambios para
 * todos, y esto limita las LECTURAS a quienes tienen que poder ver los reportes
 * y resolver la deuda. Un Recepcionista o un repartidor no tienen nada que
 * hacer en un local suspendido.
 *
 * Quedo pendiente al implementar la fase 1.4, porque necesita los roles en el
 * contexto de la sesion y eso llego con `puede()`.
 *
 * docs/Backend: "Estados del tenant".
 */
export function canUseSuspendedTenant(permissions: EffectivePermissions): boolean {
  return permissions.templateKeys.some((key) =>
    ROLES_WITH_SUSPENDED_ACCESS.includes(key),
  );
}

/**
 * Si el usuario puede hacer algo en una sucursal.
 *
 * Es la base de `puede()` de la fase 2. Se deja aca, en el dominio, para que la
 * regla este en un solo lugar y el middleware sea solo el envoltorio HTTP.
 */
export function can(
  permissions: EffectivePermissions,
  permission: Permission,
  branchId: string | null,
): boolean {
  if (permissions.tenantWide.includes(permission)) return true;

  // Un permiso de alcance total nunca se cumple por sucursal.
  if (TENANT_WIDE_PERMISSIONS.includes(permission)) return false;

  if (branchId === null) return false;

  return (permissions.byBranch[branchId] ?? []).includes(permission);
}
