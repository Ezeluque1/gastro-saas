import { BusinessRuleError } from '../../../shared/errors/index.js';

import type { Permission } from './permissions.js';

/**
 * Reglas de los usuarios del local.
 *
 * Funciones puras: contestan "se puede o no", y el caso de uso decide que hacer
 * con la respuesta.
 *
 * docs/Backend: "Recuperacion de contrasena y cierre de sesiones" (Quien
 * restablece a quien) y "Endpoints por modulo" (Usuarios y roles).
 */

/* -------------------------------------------------------------------------- */
/* Errores                                                                    */
/* -------------------------------------------------------------------------- */

/** 422: la operacion dejaria al local sin ningun Dueno activo. */
export function lastOwnerError(): BusinessRuleError {
  return new BusinessRuleError({
    code: 'last_owner',
    title: 'Ultimo Dueno',
    detail:
      'El local tiene que conservar al menos un Dueno activo. Asignale el rol a otro usuario antes.',
  });
}

/** 403: el rol del usuario no alcanza para restablecerle la clave al otro. */
export function cannotResetError(detail: string): BusinessRuleError {
  return new BusinessRuleError({
    code: 'cannot_reset_password',
    title: 'No podes restablecer esa clave',
    detail,
  });
}

/* -------------------------------------------------------------------------- */
/* Jerarquia de roles                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Orden de los roles de la plantilla, para decidir quien restablece a quien.
 *
 * El Recepcionista y el repartidor comparten nivel: el documento los nombra
 * juntos como "los que el Encargado puede restablecer", y no dice que uno este
 * sobre el otro.
 *
 * Un rol que creo el local no tiene clave de plantilla y por lo tanto no tiene
 * nivel: queda en 0. Ver `canResetPasswordOf` para que eso NO abra un agujero.
 */
const RANKS: Readonly<Record<string, number>> = {
  owner: 3,
  manager: 2,
  cashier: 1,
  courier: 1,
};

/** El nivel mas alto entre los roles asignados. 0 si ninguno tiene plantilla. */
export function roleRank(templateKeys: readonly string[]): number {
  return templateKeys.reduce((max, key) => Math.max(max, RANKS[key] ?? 0), 0);
}

/**
 * Permisos que vuelven administrador a quien los tenga.
 *
 * Los tres que deciden **quien entra y que puede hacer**. Un rol con cualquiera
 * de estos equivale en poder a un Dueno, aunque no sea el rol Dueno.
 *
 * Los tres son de alcance total (`TENANT_WIDE_PERMISSIONS`), y tiene que ser
 * asi: la lista se compara contra los permisos de alcance total del destino. Un
 * permiso por sucursal no entra aca — `users.reset_password`, por ejemplo, lo
 * trae el Encargado por plantilla, y ya lo ordena el nivel de rol.
 *
 * `prices.edit` y `data.export` tambien son de alcance total y quedan **afuera**
 * a proposito: dan poder sobre los datos, no sobre las cuentas, y meterlos haria
 * que un Encargado no pudiera restablecerle la clave a un Recepcionista al que
 * el Dueno le dio permiso de exportar.
 */
const ADMIN_PERMISSIONS: readonly Permission[] = [
  'users.manage',
  'roles.manage',
  'settings.manage',
];

/** Lo que hace falta saber del usuario al que se le quiere tocar la clave. */
export interface ResetTarget {
  readonly templateKeys: readonly string[];
  /** Permisos efectivos de alcance total del usuario destino. */
  readonly tenantWidePermissions: readonly Permission[];
}

export interface ResetActor {
  readonly templateKeys: readonly string[];
  readonly isOwner: boolean;
}

/**
 * Si `actor` puede restablecerle la clave a `target`.
 *
 * El documento fija dos reglas:
 *
 *  - El Dueno restablece a Encargado, Recepcionista y Delivery.
 *  - "Nadie restablece a un usuario de rol igual o superior, **salvo un Dueno
 *    sobre otro Dueno**."
 *
 * Restablecer una clave es, en la practica, poder entrar como esa persona: el
 * que la genera la ve. Por eso la regla no es cosmetica — es lo que evita que un
 * Encargado se convierta en Dueno pasando por la cuenta de su jefe.
 *
 * **El caso que el documento no cubre: los roles que crea el local.** No tienen
 * clave de plantilla, asi que por nivel quedarian en 0 y cualquiera con el
 * permiso podria restablecerlos. Eso seria un agujero: el Dueno puede crear un
 * rol con `users.manage` y, por ese camino, un Encargado tomaria una cuenta con
 * mas poder que la suya. Se cierra con una segunda condicion — **a un usuario
 * con permisos de administracion solo le restablece la clave un Dueno** —, que
 * es la lectura conservadora de "rol igual o superior" cuando el nivel no
 * alcanza para ordenarlos.
 *
 * Decidido al implementar la fase 2.3.
 */
export function canResetPasswordOf(actor: ResetActor, target: ResetTarget): boolean {
  const targetEsAdmin = target.tenantWidePermissions.some((permission) =>
    ADMIN_PERMISSIONS.includes(permission),
  );

  // Un Dueno puede con cualquiera, incluido otro Dueno. Es la excepcion
  // explicita del documento, y la unica forma de que un Dueno que perdio el
  // acceso lo recupere sin llamar a la plataforma.
  if (actor.isOwner) return true;

  if (targetEsAdmin) return false;

  return roleRank(actor.templateKeys) > roleRank(target.templateKeys);
}

/* -------------------------------------------------------------------------- */
/* Ultimo Dueno                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Si la operacion dejaria al local sin Dueno.
 *
 * Se cuenta sobre los Duenos ACTIVOS distintos del usuario que se esta tocando:
 * si no queda ninguno, el local se queda sin nadie que pueda administrar roles,
 * usuarios ni configuracion — y recuperarlo requeriria entrar a la base a mano.
 *
 * Vale para la baja y tambien para el reemplazo de asignaciones, porque quitarle
 * el rol al unico Dueno tiene exactamente el mismo efecto que darlo de baja.
 */
export function wouldLeaveNoOwner(otherActiveOwners: number): boolean {
  return otherActiveOwners === 0;
}
