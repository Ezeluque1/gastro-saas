/**
 * Reglas puras de la auditoria.
 *
 * `audit_log` es una tabla de **solo agregar**: no se edita ni se borra. Es lo
 * que el Dueno revisa cuando algo no cuadra, asi que una entrada que se pueda
 * cambiar despues no sirve para nada.
 *
 * docs/Backend: "Modelo de datos" (Auditoria) y "Permisos por defecto de cada
 * rol" (Acciones siempre auditadas).
 */

/** Una entrada, tal como la pide quien hizo el cambio. */
export interface AuditEntry {
  /** Quien lo hizo. `null` cuando no fue un usuario (el bot, una tarea). */
  readonly userId: string | null;
  /** Nombre de la tabla que se toco. */
  readonly entity: string;
  readonly entityId: string;
  /** Que se hizo, en snake_case: `created`, `permissions_replaced`. */
  readonly action: string;
  /** Estado antes y despues. `null` en un alta o una baja, segun corresponda. */
  readonly before?: unknown;
  readonly after?: unknown;
}

/**
 * Claves que NUNCA se escriben en la auditoria.
 *
 * El esquema lo exige: "nunca se guardan hashes de clave ni tokens". No es solo
 * prolijidad — la auditoria la lee el Dueno desde una pantalla (fase 7), asi que
 * un hash ahi adentro es un hash expuesto a cualquiera con `audit.view`, y
 * encima queda en una tabla que a proposito no se puede corregir.
 *
 * La lista es por nombre de clave y no por tabla, para que alcance tambien a lo
 * que todavia no existe: cualquier campo que termine en estos nombres se va.
 */
const REDACTED_KEYS: readonly string[] = [
  'passwordHash',
  'password_hash',
  'password',
  'newPassword',
  'currentPassword',
  'activationTokenHash',
  'activation_token_hash',
  'codeHash',
  'code_hash',
  'tokenHash',
  'token_hash',
  'token',
  'code',
];

/**
 * Saca los secretos de un estado antes de guardarlo.
 *
 * Se aplica DENTRO del caso de uso de auditoria y no en cada llamador, a
 * proposito: si dependiera de que quien audita se acuerde, el dia que alguien se
 * olvide el hash queda escrito en una tabla que no se puede corregir. Acá el
 * olvido no es posible.
 *
 * Recorre objetos y arreglos. Lo que no es objeto pasa tal cual: un `before`
 * que sea un string no tiene claves que tapar.
 */
export function redactSensitive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSensitive);

  if (typeof value !== 'object' || value === null) return value;

  // Las fechas son objetos pero no tienen claves propias que interesen: si se
  // recorrieran, saldrian como `{}` y se perderia el dato.
  if (value instanceof Date) return value;

  const out: Record<string, unknown> = {};

  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    if (REDACTED_KEYS.includes(key)) {
      // Queda la marca y no la clave borrada: que el campo cambio es parte de
      // lo que el Dueno tiene que poder ver.
      out[key] = '[redactado]';
      continue;
    }

    out[key] = redactSensitive(inner);
  }

  return out;
}
