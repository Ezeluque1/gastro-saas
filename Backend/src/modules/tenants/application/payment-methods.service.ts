import type { Tx } from '../../../shared/db/index.js';
import { NotFoundError } from '../../../shared/errors/index.js';
import type { AuditService } from '../../audit/index.js';
import type {
  PaymentMethodRepository,
  PaymentMethodType,
  PaymentMethodView,
} from '../domain/payment-method.repository.js';

/**
 * Casos de uso de los medios de pago.
 *
 * **Sin `version`.** Es la unica entidad editable de la fase 2 sin control de
 * ediciones simultaneas: la tabla no tiene la columna y la tabla de endpoints
 * no la pide, a diferencia de ajustes, sucursales, roles y usuarios. Tiene dos
 * campos y se toca una vez al dar de alta el local. Queda anotado como
 * pendiente.
 *
 * docs/Backend: "Endpoints por modulo" (Local, ajustes, sucursales y medios de
 * pago).
 */

const ENTITY = 'payment_methods';

export class PaymentMethodsService {
  constructor(
    private readonly repo: PaymentMethodRepository,
    private readonly audit: AuditService,
  ) {}

  list(tx: Tx): Promise<readonly PaymentMethodView[]> {
    return this.repo.list(tx);
  }

  async create(
    tx: Tx,
    tenantId: string,
    actorUserId: string,
    data: { name: string; type: PaymentMethodType },
  ): Promise<PaymentMethodView> {
    const id = await this.repo.create(tx, { tenantId, ...data });

    const medio = await this.require(tx, id);

    await this.audit.record(tx, tenantId, {
      userId: actorUserId,
      entity: ENTITY,
      entityId: id,
      action: 'created',
      after: { name: medio.name, type: medio.type },
    });

    return medio;
  }

  async rename(
    tx: Tx,
    tenantId: string,
    actorUserId: string,
    data: { id: string; name: string },
  ): Promise<PaymentMethodView> {
    const antes = await this.require(tx, data.id);

    await this.repo.update(tx, data);

    await this.audit.record(tx, tenantId, {
      userId: actorUserId,
      entity: ENTITY,
      entityId: data.id,
      action: 'renamed',
      before: { name: antes.name },
      after: { name: data.name },
    });

    return this.require(tx, data.id);
  }

  async deactivate(
    tx: Tx,
    tenantId: string,
    actorUserId: string,
    id: string,
  ): Promise<void> {
    const antes = await this.require(tx, id);

    // Ya dado de baja: el estado pedido es el estado actual, asi que no es un
    // error ni se audita de nuevo. Mismo criterio que reactivar un usuario que
    // ya esta activo.
    if (!antes.active) return;

    await this.repo.deactivate(tx, id);

    await this.audit.record(tx, tenantId, {
      userId: actorUserId,
      entity: ENTITY,
      entityId: id,
      action: 'deactivated',
      before: { active: true, name: antes.name },
      after: { active: false },
    });
  }

  private async require(tx: Tx, id: string): Promise<PaymentMethodView> {
    const medio = await this.repo.findById(tx, id);

    if (medio === null) throw new NotFoundError('El medio de pago no existe.');

    return medio;
  }
}
