import type { Tx } from '../../../shared/db/index.js';

/**
 * Puertos del modulo `auth`: las INTERFACES.
 *
 * Viven en `domain/` para que los casos de uso dependan de ellas y no de
 * Prisma.
 */

/** Un usuario tal como lo necesita el login. */
export interface UserForLogin {
  readonly id: string;
  readonly login: string;
  readonly name: string;
  readonly email: string | null;
  readonly passwordHash: string | null;
  readonly mustChangePassword: boolean;
  readonly passwordExpiresAt: Date | null;
  readonly active: boolean;
  /** Claves de plantilla de sus roles, para calcular la duracion de la sesion. */
  readonly roleTemplateKeys: readonly (string | null)[];
}

/** Un usuario pendiente de activar. */
export interface UserForActivation {
  readonly id: string;
  readonly activationExpiresAt: Date | null;
}

export interface SessionRepository {
  /** `null` si no existe, esta dado de baja o pertenece a otro local. */
  findUserByLogin(tx: Tx, login: string): Promise<UserForLogin | null>;

  /** Busca por el HASH del token de activacion, nunca por el token. */
  findUserByActivationTokenHash(
    tx: Tx,
    tokenHash: string,
  ): Promise<UserForActivation | null>;

  /**
   * Fija la clave y consume el token de activacion en una sola sentencia.
   *
   * Que sea una sola importa: si el borrado del token fuera aparte, dos
   * activaciones simultaneas con el mismo link podrian pasar las dos. Devuelve
   * cuantas filas cambio, asi el caso de uso puede detectar la carrera.
   */
  activateUser(
    tx: Tx,
    data: { userId: string; passwordHash: string; verifyEmail: boolean },
  ): Promise<number>;

  createSession(
    tx: Tx,
    data: {
      tenantId: string;
      userId: string;
      tokenHash: string;
      expiresAt: Date;
      device: string | null;
    },
  ): Promise<string>;

  findSessionByTokenHash(
    tx: Tx,
    tokenHash: string,
  ): Promise<{
    id: string;
    tenantId: string;
    userId: string | null;
    expiresAt: Date;
    revokedAt: Date | null;
  } | null>;

  /** Marca `revoked_at`. Idempotente. */
  revokeSession(tx: Tx, sessionId: string): Promise<void>;

  /** Revoca TODAS las sesiones de un usuario. Devuelve cuantas. */
  revokeAllSessionsOf(tx: Tx, userId: string): Promise<number>;

  touchSession(tx: Tx, sessionId: string): Promise<void>;

  /** Reemplaza el hash de la clave, cuando los parametros de argon2 cambiaron. */
  updatePasswordHash(
    tx: Tx,
    data: { userId: string; passwordHash: string },
  ): Promise<void>;
}
