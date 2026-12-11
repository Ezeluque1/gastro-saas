import { randomInt } from 'node:crypto';

/**
 * Clave temporal para los usuarios que no tienen email.
 *
 * El Dueno se activa con un link y se recupera por email, pero un Recepcionista
 * o un repartidor pueden no tener casilla. Para ellos el sistema genera una
 * clave, la muestra UNA vez en pantalla y guarda solo el hash.
 *
 * **La parte incomoda, y por que se acepta.** Quien da el alta conoce la clave
 * un rato, asi que podria entrar como el empleado. El documento lo resuelve sin
 * criptografia: si alguien la usara antes, tendria que fijar una clave propia
 * (`must_change_password`), y entonces el empleado no podria entrar — esa
 * diferencia se nota enseguida y deja rastro. El vencimiento corto achica la
 * ventana.
 *
 * docs/Backend: "Recuperacion de contrasena y cierre de sesiones" (Clave
 * temporal).
 */

/**
 * Alfabeto sin caracteres ambiguos.
 *
 * Fuera el `0`/`O`, el `1`/`I`/`l` y las minusculas. La clave se dicta por
 * telefono o se copia de una pantalla a un papel, asi que una `O` que se lee
 * como cero es un llamado al Encargado; y mezclar mayusculas con minusculas
 * agrega el mismo problema con `l` y `I`.
 *
 * Quedan 32 caracteres, asi que cada uno aporta 5 bits exactos.
 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Cantidad de caracteres al azar. 12 sobre 32 posibles son 60 bits. */
const LENGTH = 12;

/** Se muestran en grupos de 4 para poder leerla sin perder la cuenta. */
const GROUP = 4;

/**
 * Vencimiento de la clave temporal.
 *
 * El documento admite 24 o 72 horas. Se eligen 72, igual que el link de
 * activacion: un empleado que entra el lunes puede recibirla el viernes, y una
 * clave vencida obliga a que el Encargado la vuelva a generar, lo que convierte
 * un problema de agenda en un pedido de soporte.
 */
export const TEMPORARY_PASSWORD_TTL_HOURS = 72;

/**
 * Genera una clave temporal.
 *
 * Usa `randomInt` de `node:crypto`, que sortea sin sesgo: con `%` sobre bytes
 * al azar los primeros caracteres del alfabeto saldrian un poco mas seguido.
 * Aca el alfabeto es potencia de dos y el sesgo no aparecería, pero se usa
 * igual `randomInt` para que cambiar el alfabeto no reintroduzca el problema en
 * silencio.
 *
 * Los guiones separan grupos y NO cuentan como entropia. Suman al largo, asi
 * que la clave pasa la politica de `shared/crypto` con margen.
 */
export function generateTemporaryPassword(): string {
  const chars: string[] = [];

  for (let i = 0; i < LENGTH; i += 1) {
    if (i > 0 && i % GROUP === 0) chars.push('-');

    // `charAt` y no el indice: con `noUncheckedIndexedAccess` el indice da
    // `string | undefined` y haria falta un `!`. `charAt` siempre devuelve
    // string, y el indice es valido por construccion.
    chars.push(ALPHABET.charAt(randomInt(0, ALPHABET.length)));
  }

  return chars.join('');
}

/** Cuando deja de servir. */
export function temporaryPasswordExpiresAt(now: Date = new Date()): Date {
  return new Date(now.getTime() + TEMPORARY_PASSWORD_TTL_HOURS * 60 * 60 * 1000);
}
