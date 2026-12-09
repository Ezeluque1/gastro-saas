import type { PermissionHandler } from '../../../shared/http/index.js';
import type { EffectivePermissions } from '../../users/index.js';
import type { SettingsService } from '../application/settings.service.js';
import type { SettingsInput } from '../domain/settings.repository.js';

/**
 * Controller de la configuracion del local.
 *
 * `GET` es de sesion y `PATCH` exige `settings.manage`, como declara la tabla
 * de endpoints. Igual que el resto del modulo, el tipo de los permisos llega por
 * `import type` — ver `branches.controller.ts`.
 */

type Handler = PermissionHandler<EffectivePermissions>;

const noStore = (res: { setHeader: (k: string, v: string) => void }): void => {
  res.setHeader('Cache-Control', 'no-store');
};

export class SettingsController {
  constructor(private readonly service: SettingsService) {}

  /** `GET /settings` — lo que el frontend necesita para dibujar la pantalla. */
  get: Handler = async ({ tx }) => ({
    status: 200,
    body: await this.service.load(tx),
    beforeSend: noStore,
  });

  /** `PATCH /settings` — con `version`. Incluye los topes. */
  update: Handler = async ({ req, tx, tenant, session }) => {
    const body = req.body as SettingsInput & { version: number };

    const settings = await this.service.update(tx, tenant.id, session.userId, body);

    return { status: 200, body: settings, beforeSend: noStore };
  };
}
