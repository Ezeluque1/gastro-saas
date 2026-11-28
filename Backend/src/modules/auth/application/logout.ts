import type { Tx } from '../../../shared/db/index.js';
import type { SessionRepository } from '../domain/session.repository.js';

/**
 * Caso de uso: cerrar la sesion actual.
 *
 * Marca `revoked_at` y nada mas: la fila se conserva para que el usuario pueda
 * ver su historial de sesiones (fase 1.4) y para auditoria.
 *
 * Es idempotente: cerrar una sesion ya cerrada no es un error.
 */
export function makeLogout(sessions: SessionRepository) {
  return async function logout(tx: Tx, sessionId: string): Promise<void> {
    await sessions.revokeSession(tx, sessionId);
  };
}

export type Logout = ReturnType<typeof makeLogout>;
