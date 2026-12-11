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

/**
 * Un usuario tal como lo necesita el cambio de clave.
 *
 * Trae el email y si esta verificado porque al cambiar la clave se avisa por
 * email, y solo a una direccion verificada.
 */
export interface UserForPasswordChange {
  readonly id: string;
  readonly name: string;
  readonly passwordHash: string | null;
  readonly email: string | null;
  readonly emailVerified: boolean;
  /** Para nombrar el local en el aviso, sin una consulta aparte. */
  readonly tenantName: string;
}

/**
 * Una sesion propia, para la pantalla de sesiones activas.
 *
 * No lleva el hash del token ni nada con lo que se pueda usar la sesion: la
 * pantalla sirve para reconocer dispositivos y cerrar los que no son, no para
 * operar con ellos.
 */
export interface OwnSession {
  readonly id: string;
  readonly device: string | null;
  readonly lastUsedAt: Date | null;
  readonly createdAt: Date;
  readonly expiresAt: Date;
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
    /**
     * De la fila del usuario, que ya se trae con la sesion.
     *
     * `false` cuando la sesion no tiene usuario (la de soporte, fase 8): esa no
     * entra a las rutas de negocio por otro camino.
     */
    mustChangePassword: boolean;
  } | null>;

  /** Marca `revoked_at`. Idempotente. */
  revokeSession(tx: Tx, sessionId: string): Promise<void>;

  /** Revoca TODAS las sesiones de un usuario. Devuelve cuantas. */
  revokeAllSessionsOf(tx: Tx, userId: string): Promise<number>;

  /**
   * Revoca las sesiones de un usuario MENOS una. Devuelve cuantas.
   *
   * Es lo que usa el cambio de clave: el documento pide revocar "las demas
   * sesiones", porque quien esta cambiando su clave no tiene que quedar afuera
   * de la sesion desde la que la cambio. El restablecimiento por email si
   * revoca todas, y para eso esta `revokeAllSessionsOf`.
   */
  revokeOtherSessionsOf(
    tx: Tx,
    data: { userId: string; exceptSessionId: string },
  ): Promise<number>;

  /**
   * Las sesiones vivas de un usuario, de la mas usada a la menos.
   *
   * Solo las que todavia sirven: una sesion revocada o vencida no es algo que
   * el usuario pueda cerrar ni que le aporte nada ver.
   */
  listActiveSessionsOf(tx: Tx, userId: string, now: Date): Promise<readonly OwnSession[]>;

  /**
   * Revoca una sesion solo si es del usuario indicado. Devuelve cuantas.
   *
   * La pertenencia se verifica en el MISMO update y no con una consulta previa:
   * asi no hay ventana entre comprobar y revocar, y el caso de uso no puede
   * olvidarse de comprobar.
   */
  revokeOwnSession(tx: Tx, data: { userId: string; sessionId: string }): Promise<number>;

  touchSession(tx: Tx, sessionId: string): Promise<void>;

  /** Lo que el cambio de clave necesita del usuario. `null` si no existe. */
  findUserById(tx: Tx, userId: string): Promise<UserForPasswordChange | null>;

  /** Reemplaza el hash de la clave, cuando los parametros de argon2 cambiaron. */
  updatePasswordHash(
    tx: Tx,
    data: { userId: string; passwordHash: string },
  ): Promise<void>;

  /**
   * Fija una clave definitiva elegida por el usuario.
   *
   * Distinto de `updatePasswordHash`: ademas del hash limpia
   * `must_change_password` y `password_expires_at`, que es lo que cierra el
   * ciclo de la clave temporal. El regrabado por cambio de parametros de argon2
   * NO tiene que tocar esas dos columnas, y por eso son dos metodos.
   */
  setPassword(tx: Tx, data: { userId: string; passwordHash: string }): Promise<void>;
}
