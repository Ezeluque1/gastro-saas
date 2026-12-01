import type { Tx } from '../../../shared/db/index.js';
import type { PlatformAuditPort } from '../domain/platform-audit.repository.js';

/**
 * Implementacion de `PlatformAuditPort`.
 *
 * SQL crudo porque no hay alternativa: llama a la funcion SECURITY DEFINER
 * `log_platform_action`, y Prisma Client no modela llamadas a funciones. No es
 * una consulta sobre una tabla, asi que el cliente tipado no aplica.
 *
 * Existe porque la aplicacion NO tiene permisos sobre `platform_audit_log`, y
 * esta bien que no los tenga: esa tabla registra lo que hace la plataforma, no
 * es de ningun local.
 */
export class SqlPlatformAudit implements PlatformAuditPort {
  async log(
    tx: Tx,
    data: {
      action: string;
      tenantId?: string | null;
      adminId?: string | null;
      detail?: Record<string, unknown>;
    },
  ): Promise<void> {
    await tx.$executeRaw`
      SELECT log_platform_action(
        ${data.action},
        ${data.tenantId ?? null}::uuid,
        ${data.adminId ?? null}::uuid,
        ${JSON.stringify(data.detail ?? {})}::jsonb
      )
    `;
  }
}
