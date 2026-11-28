import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Tokens opacos de alta entropia: sesiones, activacion de cuenta, codigos de
 * un solo uso.
 *
 * De la base solo sale el hash, asi que un volcado de la tabla no permite
 * hacerse pasar por nadie.
 *
 * SHA-256 y no argon2 a proposito: argon2 protege secretos de BAJA entropia
 * (contrasenas), donde el costo por intento es la defensa. Esto son 256 bits
 * aleatorios: no hay nada que adivinar, y un hash lento solo agregaria latencia
 * a cada request autenticada.
 */

const TOKEN_BYTES = 32;

/** Token nuevo. Se devuelve en claro una sola vez. */
export function generateToken(): string {
  // base64url: entra en una URL y en una cookie sin escapar nada.
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

/** Hash con el que se guarda y se busca. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Comparacion de hashes en tiempo constante.
 *
 * La busqueda en la base es por indice sobre el hash, asi que normalmente no
 * hace falta. Queda para cuando haya que comparar dos hashes ya cargados, como
 * en el canje de un codigo de recuperacion (fase 1.4), donde la fila se busca
 * por usuario y el codigo se compara despues.
 */
export function tokenHashEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');

  // timingSafeEqual exige el mismo largo. Los hashes hex de SHA-256 miden
  // siempre 64 caracteres, asi que un largo distinto ya es un valor invalido.
  if (bufA.length !== bufB.length) return false;

  return timingSafeEqual(bufA, bufB);
}
