/**
 * Reconoce los errores de la base que son reglas de negocio disfrazadas.
 *
 * **Por que se miran por estructura y no con las clases de Prisma.** Las clases
 * (`Prisma.PrismaClientKnownRequestError`) viven en el cliente generado, y el
 * cliente solo se usa dentro de `shared/db` — es la regla de capas que hace
 * cumplir ESLint. Mirar el campo `code` alcanza, es estable (son codigos
 * documentados de Prisma) y deja que estas funciones se usen desde cualquier
 * capa sin abrirle la puerta al cliente.
 *
 * **Por que no se consulta antes de insertar.** Preguntar "existe este nombre?"
 * y despues insertar deja una ventana entre las dos consultas: dos requests
 * simultaneas pasan las dos el chequeo y una falla igual, pero con un 500. El
 * indice unico es la unica verificacion sin ventana, asi que el camino correcto
 * es intentar e interpretar el error.
 */

/** Un error de Prisma con codigo, visto sin depender de sus clases. */
function codeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;

  const code = (error as { code?: unknown }).code;

  return typeof code === 'string' ? code : undefined;
}

/**
 * Violacion de un indice unico (Prisma `P2002`).
 *
 * El caso de uso lo traduce a `409 already_exists`.
 */
export function isUniqueViolation(error: unknown): boolean {
  return codeOf(error) === 'P2002';
}

/**
 * Violacion de una clave foranea (Prisma `P2003`), incluido el `onDelete:
 * Restrict` que protege a un rol con usuarios asignados.
 *
 * Es la red de seguridad debajo del chequeo de la aplicacion: si el chequeo
 * tuviera una ventana de carrera, la base igual no deja borrar la fila.
 */
export function isForeignKeyViolation(error: unknown): boolean {
  return codeOf(error) === 'P2003';
}
