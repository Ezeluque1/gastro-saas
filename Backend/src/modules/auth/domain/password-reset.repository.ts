import type { Tx } from '../../../shared/db/index.js';

/**
 * Puerto de la recuperacion de clave.
 *
 * Vive en `domain/` para que el caso de uso dependa de la interfaz y no de
 * Prisma.
 */

/** El usuario que puede recuperar su clave solo. */
export interface OwnerForReset {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly tenantName: string;
}

/** Un codigo emitido, tal como se lee para canjearlo. */
export interface StoredResetCode {
  readonly id: string;
  readonly codeHash: string;
  readonly expiresAt: Date;
  readonly usedAt: Date | null;
  readonly attempts: number;
}

export interface PasswordResetRepository {
  /**
   * El Dueno con ese email, si puede recuperar su clave.
   *
   * Devuelve `null` salvo que el usuario este activo, tenga `email_verified_at`
   * y tenga un rol con la clave de plantilla `owner`. El documento lo limita a
   * los Duenos: los demas roles los restablece su Encargado o el Dueno, sin
   * email de por medio.
   *
   * La busqueda es insensible a mayusculas, igual que el indice unico
   * `users_tenant_email_unique`, que esta sobre `lower(email)`.
   */
  findOwnerByEmail(tx: Tx, email: string): Promise<OwnerForReset | null>;

  /**
   * Invalida los codigos sin usar del usuario y emite uno nuevo.
   *
   * Los invalida en la misma operacion para que haya UN codigo activo por vez:
   * si los anteriores siguieran sirviendo, pedir codigos nuevos agrandaria el
   * conjunto de valores aceptados en vez de renovarlo.
   */
  issueCode(
    tx: Tx,
    data: { tenantId: string; userId: string; codeHash: string; expiresAt: Date },
  ): Promise<string>;

  /** El ultimo codigo emitido al usuario, usado o no. `null` si no hay ninguno. */
  findLatestCode(tx: Tx, userId: string): Promise<StoredResetCode | null>;

  /**
   * Suma un intento fallido.
   *
   * Tiene que quedar CONFIRMADO en la base aunque la request responda un error,
   * o el limite de cinco intentos no se aplica nunca.
   */
  countFailedAttempt(tx: Tx, codeId: string): Promise<void>;

  /** Marca el codigo como usado. Condicionado a que siga sin usar. */
  markUsed(tx: Tx, codeId: string): Promise<number>;
}
