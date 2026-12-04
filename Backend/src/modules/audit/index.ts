// Interfaz publica del modulo `audit`.
export { auditModule, createAuditModule } from './audit.module.js';
export type { AuditModule } from './audit.module.js';

export { AuditService } from './application/audit.service.js';

export { redactSensitive } from './domain/audit.js';
export type { AuditEntry } from './domain/audit.js';

// El puerto, para inyectar un doble en una prueba.
export type { AuditRepository } from './domain/audit.repository.js';
