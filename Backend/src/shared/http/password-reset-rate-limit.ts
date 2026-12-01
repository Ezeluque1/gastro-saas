import type { Request, RequestHandler } from 'express';
import rateLimit, { type RateLimitRequestHandler } from 'express-rate-limit';

import { config } from '../../config/index.js';
import { RateLimitedError } from '../errors/index.js';

/**
 * Limites de la recuperacion de clave.
 *
 * Son dos, y tapan agujeros distintos:
 *
 *  - **Pedidos por hora**, como pide el documento. Sin esto, pedir codigos
 *    nuevos sin parar agranda el conjunto de valores aceptados hasta que uno
 *    coincida con el que se esta probando. Tambien evita usar el sistema para
 *    inundar de emails la casilla de otra persona.
 *  - **Canjes**, que el contador de `attempts` NO cubre: ese contador es por
 *    codigo, asi que no frena a quien prueba un codigo distinto contra muchos
 *    emails.
 *
 * El estado vive en memoria, igual que el limite de login: alcanza porque el
 * MVP corre UNA instancia. Con varias habria que moverlo a la base, o el limite
 * se multiplica por la cantidad de instancias.
 *
 * docs/Backend: "Recuperacion de contrasena y cierre de sesiones".
 */

const WINDOW_MS = 60 * 60 * 1000;

/**
 * Pedidos de codigo por (local, email) en una hora.
 *
 * Tres y no uno: el primer email puede caer en spam o el Dueno puede tipear mal
 * su direccion, y quedarse una hora sin poder reintentar seria peor que el
 * riesgo que evita.
 */
const PER_EMAIL_REQUESTS = 3;

/**
 * Canjes por (local, email) en una hora.
 *
 * Mas alto que el de pedidos porque equivocarse tipeando seis digitos es
 * normal, pero muy por debajo del millon de combinaciones.
 */
const PER_EMAIL_CONFIRMS = 10;

/** El rechazo sale por el manejador central como `rate_limited`. */
const rejectWithAppError: RequestHandler = (_req, _res, next) => {
  next(new RateLimitedError(WINDOW_MS / 1000));
};

/**
 * Identifica el local de la request.
 *
 * Usa el id YA resuelto por `tenantFromSlug`, que corre antes. No alcanza con
 * `req.params['slug']`: sin `mergeParams` un router hijo no lo recibe, y todos
 * los locales terminarian compartiendo contador.
 */
function localKey(req: Request): string {
  if (req.tenant !== undefined) return req.tenant.id;

  const slug = req.params['slug'];
  return typeof slug === 'string' && slug.length > 0 ? slug : 'sin-local';
}

/**
 * Lee el email del cuerpo, en minusculas.
 *
 * En minusculas para que cambiar una letra de caja no duplique el cupo: el
 * email identifica la misma cuenta de cualquiera de las dos formas, porque el
 * indice unico esta sobre `lower(email)`.
 */
function emailKey(body: unknown): string {
  if (typeof body !== 'object' || body === null) return 'sin-email';

  const value = (body as Record<string, unknown>)['email'];

  return typeof value === 'string' && value.length > 0
    ? value.toLowerCase().slice(0, 180)
    : 'sin-email';
}

/** Opciones solo para poder probar los limites. Ver `login-rate-limit.ts`. */
export interface PasswordResetRateLimitOptions {
  readonly limit?: number;
  readonly enabledInTests?: boolean;
}

function build(
  prefijo: string,
  porDefecto: number,
  options: PasswordResetRateLimitOptions,
): RateLimitRequestHandler {
  return rateLimit({
    windowMs: WINDOW_MS,
    limit: options.limit ?? porDefecto,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => config.isTest && options.enabledInTests !== true,
    keyGenerator: (req) => `${prefijo}:${localKey(req)}:${emailKey(req.body)}`,
    handler: rejectWithAppError,
  });
}

/** Limite de pedidos de codigo. */
export function passwordResetRequestLimit(
  options: PasswordResetRateLimitOptions = {},
): RateLimitRequestHandler {
  return build('reset-pedido', PER_EMAIL_REQUESTS, options);
}

/** Limite de canjes de codigo. */
export function passwordResetConfirmLimit(
  options: PasswordResetRateLimitOptions = {},
): RateLimitRequestHandler {
  return build('reset-canje', PER_EMAIL_CONFIRMS, options);
}
