import type { Request, RequestHandler } from 'express';
import rateLimit, { type RateLimitRequestHandler } from 'express-rate-limit';

import { config } from '../../config/index.js';
import { RateLimitedError } from '../errors/index.js';

/**
 * Limite de intentos de login.
 *
 * Son DOS limites, como pide el documento:
 *
 *  - por (local, usuario): frena probar claves contra una cuenta concreta.
 *  - por IP: frena probar una clave comun contra muchas cuentas, que el limite
 *    anterior no detecta porque cada intento va a un usuario distinto.
 *
 * El estado vive en memoria. Alcanza porque el MVP corre UNA instancia; si
 * algun dia hay varias, hay que moverlo a la base o a un almacen compartido, o
 * el limite se multiplica por la cantidad de instancias.
 *
 * docs/Backend: "Proteccion del login" y la tabla de codigos de error.
 */

const WINDOW_MS = 15 * 60 * 1000;

/** Intentos por (local, usuario) en 15 minutos. */
const PER_ACCOUNT = 10;

/**
 * Intentos por IP en 15 minutos.
 *
 * Mas alto que el de cuenta a proposito: en un local, todas las cajas salen por
 * la misma IP, y varios empleados entrando al empezar el turno no tienen que
 * chocar con el limite.
 */
const PER_IP = 60;

/**
 * El rechazo sale por el manejador central como `rate_limited`, con la cabecera
 * `Retry-After`, igual que cualquier otro error del contrato.
 */
const rejectWithAppError: RequestHandler = (_req, _res, next) => {
  next(new RateLimitedError(WINDOW_MS / 1000));
};

/**
 * Identifica el local de la request.
 *
 * Usa el id YA resuelto por `tenantFromSlug`, que corre antes.
 *
 * No alcanza con `req.params['slug']`: un router hijo de Express no recibe los
 * params del padre salvo que se cree con `mergeParams`, asi que ahi el slug
 * llegaba `undefined` y TODOS los locales compartian contador. Con eso, un
 * local podia dejar sin login al usuario `dueno` de todos los demas. Lo
 * encontro la prueba "no mezcla el mismo usuario de locales distintos".
 */
function localKey(req: Request): string {
  if (req.tenant !== undefined) return req.tenant.id;

  const slug = req.params['slug'];
  return typeof slug === 'string' && slug.length > 0 ? slug : 'sin-local';
}

/**
 * Lee el login del cuerpo, normalizado.
 *
 * En minusculas para que `Dueno` y `dueno` compartan contador: si no, cambiar
 * una letra duplicaria el cupo de intentos.
 */
function loginKey(body: unknown): string {
  if (typeof body !== 'object' || body === null) return 'sin-login';

  const value = (body as Record<string, unknown>)['login'];

  return typeof value === 'string' && value.length > 0
    ? value.toLowerCase().slice(0, 60)
    : 'sin-login';
}

/**
 * Opciones solo para poder probar el limite.
 *
 * En produccion no se pasan: los valores de arriba son los que rigen. Sin esto
 * el limite no se podria probar, porque se saltea en el entorno de pruebas para
 * que los contadores no se compartan entre casos.
 */
export interface LoginRateLimitOptions {
  readonly limit?: number;
  readonly enabledInTests?: boolean;
}

/** Limite por (local, usuario). */
export function loginRateLimitPerAccount(
  options: LoginRateLimitOptions = {},
): RateLimitRequestHandler {
  return rateLimit({
    windowMs: WINDOW_MS,
    limit: options.limit ?? PER_ACCOUNT,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => config.isTest && options.enabledInTests !== true,
    keyGenerator: (req) => `login:${localKey(req)}:${loginKey(req.body)}`,
    handler: rejectWithAppError,
  });
}

/** Limite por IP. */
export function loginRateLimitPerIp(
  options: LoginRateLimitOptions = {},
): RateLimitRequestHandler {
  return rateLimit({
    windowMs: WINDOW_MS,
    limit: options.limit ?? PER_IP,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => config.isTest && options.enabledInTests !== true,
    handler: rejectWithAppError,
  });
}
