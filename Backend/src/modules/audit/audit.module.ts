import { AuditService } from './application/audit.service.js';
import { PrismaAuditRepository } from './infrastructure/prisma-audit.repository.js';

/**
 * Configuracion del modulo `audit`.
 *
 * No tiene rutas todavia: la pantalla del historial es Fase 7. Por ahora el
 * modulo existe para que otros modulos escriban su rastro.
 */
export interface AuditModule {
  readonly service: AuditService;
}

export function createAuditModule(): AuditModule {
  return { service: new AuditService(new PrismaAuditRepository()) };
}

export const auditModule = createAuditModule();
