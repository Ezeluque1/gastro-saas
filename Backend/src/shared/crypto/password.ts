import argon2 from 'argon2';

/**
 * Hash y verificacion de contrasenas.
 *
 * Vive en `shared/` y no en un modulo porque la fase 1.4 lo necesita tambien
 * para el cambio de clave, la clave temporal y la recuperacion por email.
 *
 * docs/Backend: "Autenticacion" (Contrasenas) y "Recuperacion de contrasena y
 * cierre de sesiones" (Seguridad).
 */

/**
 * Parametros de argon2id, segun la guia de OWASP para 2024-2025:
 * m=19456 KiB (19 MiB), t=2, p=1.
 *
 * El costo es a proposito: con un hash rapido, una filtracion de la tabla de
 * usuarios se convierte en claves en claro en horas. Son contrasenas de
 * personas, o sea de baja entropia, y ahi el costo por intento ES la defensa.
 *
 * Esto NO aplica a los tokens de sesion ni de activacion: son 256 bits
 * aleatorios, no hay nada que adivinar, y ahi argon2 solo agregaria latencia.
 * Esos van con SHA-256.
 */
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

/**
 * Verifica una contrasena contra su hash.
 *
 * No recibe los parametros: argon2 los guarda DENTRO del hash, asi que un hash
 * viejo se verifica con los parametros con los que se creo. Eso es lo que
 * permite subir el costo sin invalidar las claves existentes (ver needsRehash).
 *
 * Devuelve `false` ante un hash corrupto o de otro formato en vez de lanzar: el
 * login tiene que responder lo mismo en todos los casos de fallo, y una
 * excepcion aca terminaria en un 500 que delata que la cuenta existe.
 */
export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

/**
 * Si el hash se creo con parametros mas debiles que los actuales.
 *
 * Cuando se sube el costo (porque las maquinas mejoran), las claves ya
 * guardadas siguen funcionando con los parametros viejos y nadie se enteraria.
 * El login llama a esto despues de verificar bien y, si da `true`, vuelve a
 * hashear con los parametros nuevos: es el unico momento en que se tiene la
 * clave en claro para poder hacerlo.
 */
export function needsRehash(hash: string): boolean {
  try {
    return argon2.needsRehash(hash, ARGON2_OPTIONS);
  } catch {
    // Un hash que no se puede ni leer conviene reemplazarlo.
    return true;
  }
}

/**
 * Hash senuelo, para gastar el mismo tiempo cuando el usuario no existe.
 *
 * Sin esto, el login responde mucho mas rapido ante un usuario inexistente que
 * ante una clave incorrecta, y ese solo detalle permite enumerar cuentas — con
 * lo cual "el mismo error en los tres casos" deja de servir para nada.
 *
 * Se calcula una vez al arrancar, con los mismos parametros, asi que
 * verificarlo cuesta lo mismo que verificar uno real.
 */
let decoyHash: Promise<string> | null = null;

function getDecoyHash(): Promise<string> {
  // Una clave aleatoria que nadie conoce: el resultado siempre va a ser false.
  decoyHash ??= hashPassword(`senuelo-${String(Math.random())}-${String(Date.now())}`);
  return decoyHash;
}

/**
 * Gasta el tiempo de una verificacion sin tener un hash real contra el que
 * comparar. Siempre devuelve `false`.
 */
export async function verifyAgainstDecoy(password: string): Promise<false> {
  await verifyPassword(await getDecoyHash(), password);
  return false;
}

/* -------------------------------------------------------------------------- */
/* Politica de contrasena                                                     */
/* -------------------------------------------------------------------------- */

/** Minimo que fija el documento. */
export const MIN_PASSWORD_LENGTH = 8;

/**
 * Las claves mas usadas, que se rechazan aunque cumplan el largo.
 *
 * No pretende ser una lista completa: filtra lo que un empleado apurado pondria
 * en el primer ingreso. La lista larga de contrasenas filtradas es una mejora
 * posterior, y requiere una dependencia o un archivo de datos.
 */
const COMMON_PASSWORDS = new Set([
  '12345678',
  '123456789',
  '1234567890',
  'password',
  'contrasena',
  'contraseña',
  'qwertyui',
  'qwerty123',
  'iloveyou',
  'admin123',
  'password1',
  'password123',
  '11111111',
  '00000000',
  'abcd1234',
  'aaaaaaaa',
  'rotiseria',
]);

export type PasswordProblem = 'too_short' | 'too_common' | 'only_whitespace';

/** `null` si la clave sirve. */
export function checkPassword(password: string): PasswordProblem | null {
  if (password.trim().length === 0) return 'only_whitespace';
  if (password.length < MIN_PASSWORD_LENGTH) return 'too_short';
  if (COMMON_PASSWORDS.has(password.toLowerCase())) return 'too_common';
  return null;
}
