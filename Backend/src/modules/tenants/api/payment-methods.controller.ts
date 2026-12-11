import type { PermissionHandler } from '../../../shared/http/index.js';
import type { EffectivePermissions } from '../../users/index.js';
import type { PaymentMethodsService } from '../application/payment-methods.service.js';
import type { PaymentMethodType } from '../domain/payment-method.repository.js';

/**
 * Controller de los medios de pago.
 *
 * `GET` es de sesion —al cobrar hay que poder elegir uno— y las escrituras
 * exigen `settings.manage`.
 */

type Handler = PermissionHandler<EffectivePermissions>;

const noStore = (res: { setHeader: (k: string, v: string) => void }): void => {
  res.setHeader('Cache-Control', 'no-store');
};

export class PaymentMethodsController {
  constructor(private readonly service: PaymentMethodsService) {}

  /** `GET /payment-methods` */
  list: Handler = async ({ tx }) => ({
    status: 200,
    body: { data: await this.service.list(tx) },
    beforeSend: noStore,
  });

  /** `POST /payment-methods` */
  create: Handler = async ({ req, tx, tenant, session }) => {
    const body = req.body as { name: string; type: PaymentMethodType };

    const medio = await this.service.create(tx, tenant.id, session.userId, body);

    return {
      status: 201,
      body: medio,
      beforeSend: (res) => {
        noStore(res);
        res.setHeader('Location', `/l/${tenant.slug}/api/v1/payment-methods/${medio.id}`);
      },
    };
  };

  /** `PATCH /payment-methods/:id` — solo el nombre. */
  rename: Handler = async ({ req, tx, tenant, session }) => {
    const { id } = req.params as { id: string };
    const body = req.body as { name: string };

    const medio = await this.service.rename(tx, tenant.id, session.userId, {
      id,
      name: body.name,
    });

    return { status: 200, body: medio, beforeSend: noStore };
  };

  /** `DELETE /payment-methods/:id` — baja logica. */
  deactivate: Handler = async ({ req, tx, tenant, session }) => {
    const { id } = req.params as { id: string };

    await this.service.deactivate(tx, tenant.id, session.userId, id);

    return { status: 204 };
  };
}
