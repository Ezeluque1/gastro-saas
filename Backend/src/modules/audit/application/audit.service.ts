import type { Tx } from '../../../shared/db/index.js';
import { redactSensitive, type AuditEntry } from '../domain/audit.js';
import type { AuditRepository } from '../domain/audit.repository.js';

/**
 * Casos de uso de la auditoria. Hoy uno solo: registrar.
 *
 * La lectura del historial (`GET /audit-log`, con paginacion por cursor) es
 * Fase 7. Esta mitad nace ahora porque el documento pide auditar los cambios de
 * permisos, y el primero llega con `PUT /roles/{id}/permissions`.
 */
export class AuditService {
  constructor(private readonly repo: AuditRepository) {}

  /**
   * Escribe una entrada, con los secretos ya tapados.
   *
   * La redaccion pasa aca y no en el llamador: asi no depende de que quien
   * audita se acuerde. Ver `redactSensitive` para por que importa tanto.
   */
  async record(tx: Tx, tenantId: string, entry: AuditEntry): Promise<string> {
    return this.repo.append(tx, tenantId, {
      ...entry,
      ...(entry.before === undefined ? {} : { before: redactSensitive(entry.before) }),
      ...(entry.after === undefined ? {} : { after: redactSensitive(entry.after) }),
    });
  }
}
