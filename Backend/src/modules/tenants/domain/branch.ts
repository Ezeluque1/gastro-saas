import { BusinessRuleError } from '../../../shared/errors/index.js';

/**
 * Reglas de las sucursales.
 *
 * docs/Backend: "Endpoints por modulo" (Local, ajustes, sucursales y medios de
 * pago).
 */

/** 422: el plan del local no admite otra sucursal. */
export function planLimitReachedError(max: number): BusinessRuleError {
  return new BusinessRuleError({
    code: 'plan_limit_reached',
    title: 'Tope del plan',
    detail: `El plan permite ${String(max)} sucursales. Para mas, hay que contactar a la plataforma.`,
    extra: { maxBranches: max },
  });
}

/**
 * 422: no se puede dar de baja la ultima sucursal activa.
 *
 * Codigo nuevo, decidido al implementar la fase 2.4. El documento solo preveia
 * `branch_in_use` (caja abierta o pedidos en curso), que es otro motivo: ahi el
 * problema es que la sucursal esta ocupada, y aca que el local se quedaria sin
 * ninguna. Reusar ese codigo haria que el frontend explicara mal lo que paso.
 *
 * Es el mismo razonamiento que `last_owner`: el stock, la caja y los pedidos son
 * POR sucursal, asi que un local sin sucursales no puede operar, y como tampoco
 * hay endpoint que reactive una sucursal, saldria de eso tocando la base.
 */
export function lastBranchError(): BusinessRuleError {
  return new BusinessRuleError({
    code: 'last_branch',
    title: 'Ultima sucursal',
    detail:
      'El local tiene que conservar al menos una sucursal activa. Crea otra antes de dar de baja esta.',
  });
}

/**
 * Si se puede dar de baja, mirando cuantas OTRAS sucursales activas quedan.
 *
 * El `branch_in_use` del documento —caja abierta o pedidos en curso— todavia no
 * se puede verificar: `cash_sessions` es de la Fase 6 y `orders` de la Fase 5,
 * asi que no hay nada que consultar. Cuando existan, el chequeo entra aca al
 * lado de este y el endpoint no cambia.
 */
export function canDeactivateBranch(otherActiveBranches: number): boolean {
  return otherActiveBranches > 0;
}
