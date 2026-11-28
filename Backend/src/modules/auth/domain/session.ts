/**
 * Tipos y reglas de las sesiones.
 *
 * Esta capa no importa nada: ni Prisma, ni Express, ni las otras capas.
 *
 * docs/Backend: "Autenticacion" y "Proteccion CSRF".
 */

/** Nombre de la cookie de sesion de usuario. */
export const SESSION_COOKIE_NAME = '__Secure-sid';

/**
 * Duracion de la sesion por rol, en segundos.
 *
 * El documento dice que es configurable por rol y larga para el repartidor,
 * pero no da numeros. Estos son los elegidos:
 *
 *  - 12 horas para los roles de mostrador: cubren un turno completo sin tener
 *    que volver a entrar, en una computadora compartida donde cerrar sesion al
 *    irse es lo esperable.
 *  - 30 dias para el repartidor: lleva el celular encima y no deberia loguearse
 *    en cada salida.
 *
 * El riesgo de la sesion larga se cubre por otro lado: dar de baja al empleado
 * revoca sus sesiones al instante.
 */
export const SESSION_TTL_SECONDS: Record<string, number> = {
  owner: 12 * 60 * 60,
  manager: 12 * 60 * 60,
  cashier: 12 * 60 * 60,
  courier: 30 * 24 * 60 * 60,
};

/** Para un rol que el Dueno creo a mano, sin clave de plantilla. */
export const DEFAULT_SESSION_TTL_SECONDS = 12 * 60 * 60;

/**
 * Duracion de la sesion de un usuario, a partir de los roles que tiene.
 *
 * Si tiene varios, gana el mas largo: un empleado que ademas reparte no
 * deberia perder la sesion del celular por tener tambien un rol de mostrador.
 */
export function sessionTtlSeconds(templateKeys: readonly (string | null)[]): number {
  const ttls = templateKeys.map(
    (key) =>
      (key === null ? undefined : SESSION_TTL_SECONDS[key]) ??
      DEFAULT_SESSION_TTL_SECONDS,
  );

  return ttls.length === 0 ? DEFAULT_SESSION_TTL_SECONDS : Math.max(...ttls);
}

/** Una sesion valida, ya resuelta. */
export interface ActiveSession {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly expiresAt: Date;
}

/**
 * Si una sesion sirve en este momento.
 *
 * Se evalua en cada request y no se cachea: revocar tiene que ser inmediato,
 * porque la revocacion existe justo para los casos urgentes (dar de baja a un
 * empleado, suspender un local). Es una consulta indexada por hash de token.
 */
export function isSessionUsable(
  session: { expiresAt: Date; revokedAt: Date | null },
  now = new Date(),
): boolean {
  if (session.revokedAt !== null) return false;
  return session.expiresAt.getTime() > now.getTime();
}

/**
 * Estados del local que NO dejan entrar a nadie.
 *
 * `suspended` si deja entrar: el Dueno y el Encargado tienen que poder leer
 * reportes y exportar sus datos. Bloquear las escrituras es otra cosa, y va en
 * la fase 1.4.
 */
export function tenantAllowsLogin(status: string): boolean {
  return status !== 'cancelled';
}
