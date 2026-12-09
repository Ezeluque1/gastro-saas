import type { Tx } from '../../../shared/db/index.js';

/**
 * Puerto de los medios de pago.
 *
 * **No llevan `version`.** Es la unica entidad editable de la fase 2 sin control
 * de ediciones simultaneas, y es a proposito: la tabla no tiene la columna y la
 * tabla de endpoints del documento no la pide — a diferencia de `/settings`,
 * `/branches`, `/roles` y `/users`, donde si la pide. Un medio de pago tiene dos
 * campos y se toca una vez cuando se da de alta el local, asi que la ventana de
 * dos personas editandolo a la vez es teorica. Queda anotado como pendiente.
 *
 * docs/Backend: "Endpoints por modulo" (Local, ajustes, sucursales y medios de
 * pago).
 */

/** Los tipos que el esquema admite. Solo `cash` suma al efectivo esperado. */
export type PaymentMethodType = 'cash' | 'card' | 'transfer' | 'wallet';

export interface PaymentMethodView {
  readonly id: string;
  readonly name: string;
  readonly type: PaymentMethodType;
  readonly active: boolean;
}

export interface PaymentMethodRepository {
  list(tx: Tx): Promise<readonly PaymentMethodView[]>;

  /** `null` si no existe en este local. */
  findById(tx: Tx, id: string): Promise<PaymentMethodView | null>;

  create(
    tx: Tx,
    data: { tenantId: string; name: string; type: PaymentMethodType },
  ): Promise<string>;

  update(tx: Tx, data: { id: string; name: string }): Promise<void>;

  /** Baja logica: conserva los pagos historicos. */
  deactivate(tx: Tx, id: string): Promise<void>;

  /** Cuantos OTROS medios activos quedan. */
  countOtherActive(tx: Tx, exceptId: string): Promise<number>;
}
