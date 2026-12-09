import type { Tx } from '../../../shared/db/index.js';

import type { Amount, RoundingStep } from './settings.js';

/**
 * Puerto de la configuracion del local.
 *
 * Los importes y porcentajes viajan como **string decimal** y no como `number`:
 * es la convencion de la API para todo monto, y evita que un `Decimal` de la
 * base pase por un float del que vuelve con `0.1 + 0.2`.
 */

export interface SettingsView {
  /** Zona horaria IANA. Decide a que dia comercial pertenece un pedido. */
  readonly timezone: string;
  /** Hora de inicio del dia comercial, `HH:MM`. */
  readonly businessDayCutoff: string;

  /** Tope de descuento por pedido, en porcentaje. */
  readonly discountLimitPercent: Amount;
  /** Tope por egreso de caja. `"0.00"` significa que TODO egreso se aprueba. */
  readonly egressLimitAmount: Amount;
  /** Tope acumulado de egresos por turno. */
  readonly egressShiftLimitAmount: Amount;

  /** Pago pendiente al entregar: avisa o bloquea. */
  readonly pendingPaymentOnDeliver: 'warn' | 'block';
  readonly blockOnInsufficientStock: boolean;
  readonly blockCloseWithPending: boolean;

  readonly currency: string;
  readonly roundTotalTo: RoundingStep;
  readonly fixedDeliveryAmount: Amount;

  readonly version: number;
}

/** Lo que el PATCH puede cambiar. Todo junto: es un reemplazo, no un parche. */
export interface SettingsInput {
  readonly timezone: string;
  readonly businessDayCutoff: string;
  readonly discountLimitPercent: Amount;
  readonly egressLimitAmount: Amount;
  readonly egressShiftLimitAmount: Amount;
  readonly pendingPaymentOnDeliver: 'warn' | 'block';
  readonly blockOnInsufficientStock: boolean;
  readonly blockCloseWithPending: boolean;
  readonly currency: string;
  readonly roundTotalTo: RoundingStep;
  readonly fixedDeliveryAmount: Amount;
}

export interface SettingsRepository {
  /** La fila del local. La crea `create_tenant`, asi que siempre existe. */
  load(tx: Tx): Promise<SettingsView>;

  /** `null` si la version no era la actual. */
  update(
    tx: Tx,
    data: SettingsInput & { version: number },
  ): Promise<{ version: number } | null>;
}
