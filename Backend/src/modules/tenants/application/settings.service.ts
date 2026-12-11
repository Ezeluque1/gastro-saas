import type { Tx } from '../../../shared/db/index.js';
import { VersionConflictError } from '../../../shared/errors/index.js';
import type { AuditService } from '../../audit/index.js';
import type {
  SettingsInput,
  SettingsRepository,
  SettingsView,
} from '../domain/settings.repository.js';

/**
 * Casos de uso de la configuracion del local.
 *
 * docs/Backend: "Endpoints por modulo" (Local, ajustes, sucursales y medios de
 * pago).
 */

const ENTITY = 'tenant_settings';

export class SettingsService {
  constructor(
    private readonly repo: SettingsRepository,
    private readonly audit: AuditService,
  ) {}

  load(tx: Tx): Promise<SettingsView> {
    return this.repo.load(tx);
  }

  async update(
    tx: Tx,
    tenantId: string,
    actorUserId: string,
    data: SettingsInput & { version: number },
  ): Promise<SettingsView> {
    const antes = await this.repo.load(tx);

    const updated = await this.repo.update(tx, data);

    if (updated === null) throw new VersionConflictError(antes.version);

    const despues = await this.repo.load(tx);

    // Se audita el estado COMPLETO antes y despues, no el delta. Los topes de
    // descuento y de egreso salen de aca, y el documento pide registrar el tope
    // vigente en cada descuento y egreso aprobado: para reconstruir eso hace
    // falta saber cuanto valia el tope en una fecha dada.
    await this.audit.record(tx, tenantId, {
      userId: actorUserId,
      entity: ENTITY,
      // La fila es unica por local, asi que el local ES la entidad.
      entityId: tenantId,
      action: 'updated',
      before: sinVersion(antes),
      after: sinVersion(despues),
    });

    return despues;
  }
}

/** La `version` no aporta nada al historial: cambia en cada guardado. */
function sinVersion(view: SettingsView): Omit<SettingsView, 'version'> {
  const { version: _version, ...resto } = view;

  return resto;
}
