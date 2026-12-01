import { randomInt } from 'node:crypto';

/**
 * Reglas del codigo de recuperacion de clave.
 *
 * Esta capa no importa nada: ni Prisma, ni Express, ni las otras capas.
 *
 * **Por que un codigo corto y no un token largo.** El documento lo decide asi:
 * el Dueno recibe seis digitos y los tipea. Un link con un token de 256 bits
 * tendria mas entropia, pero obligaria a abrir el email en el mismo dispositivo
 * desde el que esta entrando, que en un local es justo lo que no pasa: el
 * telefono tiene el mail y la caja tiene el sistema.
 *
 * Seis digitos son un millon de combinaciones, asi que la entropia NO es la
 * defensa. Lo que lo hace seguro son los tres limites, y cada uno tapa un
 * agujero distinto:
 *
 *  - **Diez minutos de vida.** Acota la ventana.
 *  - **Cinco intentos por codigo.** Frena probar contra un codigo concreto. El
 *    contador tiene que quedar CONFIRMADO en la base aunque el intento falle, o
 *    el limite no existe; de eso se encarga `problemResult` en el controller.
 *  - **Limite de pedidos por hora.** Frena pedir codigos nuevos hasta que uno
 *    coincida con el que se esta probando.
 *
 * docs/Backend: "Recuperacion de contrasena y cierre de sesiones".
 */

/** Cuantos digitos tiene el codigo. */
export const RESET_CODE_LENGTH = 6;

/** Vida del codigo, en segundos. */
export const RESET_CODE_TTL_SECONDS = 10 * 60;

/** Intentos fallidos que soporta un codigo antes de dejar de servir. */
export const MAX_RESET_ATTEMPTS = 5;

/**
 * Un codigo nuevo.
 *
 * `randomInt` y no `Math.random()` ni un modulo sobre bytes: es un generador
 * criptografico y devuelve un entero UNIFORME en el rango pedido, sin el sesgo
 * que mete un `% 1000000` sobre bytes crudos. Con padding a la izquierda, asi
 * `000042` es un codigo tan posible como cualquier otro.
 */
export function generateResetCode(): string {
  const max = 10 ** RESET_CODE_LENGTH;

  return String(randomInt(0, max)).padStart(RESET_CODE_LENGTH, '0');
}

/** Cuando vence un codigo emitido ahora. */
export function resetCodeExpiresAt(now = new Date()): Date {
  return new Date(now.getTime() + RESET_CODE_TTL_SECONDS * 1000);
}

/**
 * Si un codigo todavia se puede canjear.
 *
 * Las tres condiciones se evaluan juntas a proposito: quien canjea no tiene que
 * poder distinguir "vencido" de "agotado" de "ya usado", porque cada distincion
 * es informacion sobre una cuenta que existe.
 */
export function isResetCodeUsable(
  code: { expiresAt: Date; usedAt: Date | null; attempts: number },
  now = new Date(),
): boolean {
  if (code.usedAt !== null) return false;
  if (code.attempts >= MAX_RESET_ATTEMPTS) return false;

  return code.expiresAt.getTime() > now.getTime();
}
