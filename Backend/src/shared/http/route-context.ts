import type { Request, RequestHandler, Response } from 'express';

import { withTenant, type Tx } from '../db/index.js';
import { NotFoundError, UnauthenticatedError } from '../errors/index.js';
import { logger } from '../logger/index.js';
import { captureError } from '../monitoring/index.js';

import { readCookie } from './cookies.js';

/**
 * Contexto de una request: el local, la transaccion y, si corresponde, la
 * sesion.
 *
 * **Por que esto son envoltorios de la ruta y no middlewares.** El documento
 * describe el ciclo como "el middleware de tenant abre la transaccion", pero
 * las transacciones interactivas de Prisma viven dentro de un callback: cuando
 * el callback termina, la transaccion se confirma. Un middleware que la abriera
 * y llamara a `next()` la cerraria antes de que el handler la use.
 *
 * El efecto es el que el documento busca: UNA transaccion por request, con
 * `app.tenant_id` fijado, y el handler recibe el `tx` ya listo.
 *
 * **Por que el handler devuelve la respuesta en vez de escribirla.** El
 * contexto NO trae `res`, a proposito. La primera version se lo pasaba y los
 * handlers hacian `res.json(...)` adentro del callback, o sea ANTES del commit:
 * el cliente recibia un 200 y su cookie de sesion mientras la transaccion
 * todavia podia fallar. Se comprobo demorando el commit 400 ms, con lo que
 * fallaron 8 pruebas. Devolviendo un resultado, la respuesta se escribe recien
 * cuando la transaccion se confirmo, que es el orden que fija el documento
 * ("si todo salio bien se confirma la transaccion" y despues "la respuesta
 * sale").
 *
 * El tercer envoltorio de esta familia, `permissionRoute`, esta en
 * `permission-route.ts`: suma la verificacion de permisos por la misma razon
 * (leer los roles necesita la transaccion del local).
 *
 * docs/Backend: "Ciclo de una request" y "Prisma y el contexto de tenant".
 */

/** El local de la URL, ya resuelto. */
export interface TenantInfo {
  readonly id: string;
  readonly slug: string;
  readonly status: string;
}

/** La sesion validada. Lo minimo que shared necesita saber de ella. */
export interface SessionInfo {
  readonly id: string;
  readonly userId: string;
  /**
   * Si el usuario entro con una clave temporal y todavia no la cambio.
   *
   * Viaja en la sesion y no se consulta aparte porque la validacion ya trae la
   * fila del usuario: pedirlo de nuevo seria una consulta mas por request.
   */
  readonly mustChangePassword: boolean;
}

/**
 * Lo que devuelve un handler.
 *
 * Se escribe DESPUES de que la transaccion se confirma.
 */
export interface RouteResult {
  readonly status: number;
  /** Sin cuerpo (204) si va `undefined`. */
  readonly body?: unknown;
  /**
   * Cookies y cabeceras. Corre despues del commit, justo antes de enviar.
   *
   * Es lo que evita fijar una cookie de sesion para una transaccion que
   * despues se revierte.
   */
  readonly beforeSend?: (res: Response) => void;
  /**
   * Efecto externo que tiene que pasar DESPUES del commit: mandar un email,
   * avisar a un servicio.
   *
   * Existe por la misma razon que `beforeSend`: un codigo de recuperacion
   * enviado por email cuya fila se revierte es un codigo que no sirve. Corre
   * cuando la transaccion ya se confirmo y la respuesta ya salio, asi que no
   * suma latencia a la request.
   *
   * Si falla, se registra y NO se propaga: la operacion ya esta confirmada y un
   * email que no salio no la puede voltear. Es la misma regla que el bus de
   * `shared/events`; no se usa ese bus porque es explicitamente para lo que no
   * es esencial a la operacion, y aca el email es la unica forma de completar
   * el flujo.
   */
  readonly afterCommit?: () => void | Promise<void>;
}

export interface TenantContext {
  readonly req: Request;
  readonly tx: Tx;
  readonly tenant: TenantInfo;
}

export interface SessionContext extends TenantContext {
  readonly session: SessionInfo;
}

export type TenantHandler = (ctx: TenantContext) => Promise<RouteResult>;
export type SessionHandler = (ctx: SessionContext) => Promise<RouteResult>;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Lo pone tenantFromSlug(). */
      tenant?: TenantInfo;
    }
  }
}

/**
 * Resuelve el `:slug` de la ruta al local y lo deja en la request.
 *
 * El resolutor se inyecta para que `shared/` no dependa de ningun modulo: la
 * dependencia va de los modulos hacia shared, nunca al reves.
 *
 * Un slug inexistente da 404 y nada mas. No se distingue de un recurso que no
 * existe, asi que no se pueden enumerar los locales de la plataforma.
 */
export function tenantFromSlug(
  resolve: (slug: string) => Promise<{ id: string; status: string } | null>,
): RequestHandler {
  return (req, _res, next) => {
    const slug = req.params['slug'];

    if (typeof slug !== 'string' || slug === '') {
      next(new NotFoundError('La ruta solicitada no existe.'));
      return;
    }

    void resolve(slug).then(
      (tenant) => {
        if (tenant === null) {
          next(new NotFoundError('La ruta solicitada no existe.'));
          return;
        }

        req.tenant = { id: tenant.id, slug, status: tenant.status };
        next();
      },
      (error: unknown) => {
        next(error);
      },
    );
  };
}

function requireTenant(req: Request): TenantInfo {
  const tenant = req.tenant;

  if (tenant === undefined) {
    // Error de armado de rutas, no del cliente: la ruta se monto sin
    // tenantFromSlug() delante.
    throw new Error('La ruta usa el contexto del local pero no resolvio el slug.');
  }

  return tenant;
}

/** Path de la cookie del local. Tiene que coincidir al fijarla y al borrarla. */
export function tenantCookiePath(slug: string): string {
  return `/l/${slug}`;
}

/** Escribe la respuesta, ya con la transaccion confirmada. */
function send(res: Response, result: RouteResult): void {
  result.beforeSend?.(res);

  if (result.body === undefined) {
    res.status(result.status).end();
  } else {
    res.status(result.status).json(result.body);
  }

  runAfterCommit(result);
}

/**
 * Dispara el efecto externo con la respuesta ya enviada.
 *
 * Su error se registra y se manda al monitoreo, pero muere aca: la transaccion
 * ya se confirmo y la respuesta ya salio, asi que propagarlo solo lograria un
 * `ERR_HTTP_HEADERS_SENT` encima del problema real.
 */
function runAfterCommit(result: RouteResult): void {
  if (result.afterCommit === undefined) return;

  void (async () => {
    try {
      await result.afterCommit?.();
    } catch (error) {
      logger.error({ err: error }, 'Fallo un efecto posterior al commit');
      captureError(error);
    }
  })();
}

/**
 * Envuelve un handler que necesita el local pero no una sesion: login,
 * activacion.
 *
 * Abre la transaccion con `app.tenant_id` ya fijado, asi que todo lo que haga
 * el handler queda limitado a ese local por RLS.
 */
export function tenantRoute(handler: TenantHandler): RequestHandler {
  return (req, res, next) => {
    let tenant: TenantInfo;

    try {
      tenant = requireTenant(req);
    } catch (error) {
      next(error);
      return;
    }

    void withTenant(tenant.id, async (tx) => handler({ req, tx, tenant })).then(
      (result) => {
        send(res, result);
      },
      (error: unknown) => {
        next(error);
      },
    );
  };
}

/**
 * Envuelve un handler que necesita una sesion valida.
 *
 * La sesion se busca DENTRO de la transaccion del local, y eso tiene una
 * consecuencia deliberada: un token valido de OTRO local simplemente no
 * aparece, porque RLS lo esconde. La respuesta es 401, igual que con un token
 * inventado, sin forma de averiguar que el token sirve en otro lado.
 *
 * El documento preve un 403 `tenant_mismatch` para ese caso, que supone buscar
 * la sesion sin contexto de tenant. Se eligio no hacerlo: requeriria otra
 * funcion SECURITY DEFINER que lea `user_sessions`, agrandando la superficie
 * que saltea el aislamiento, y daria una pista que hoy no se da.
 */
export function sessionRoute(
  validate: (tx: Tx, token: string) => Promise<SessionInfo | null>,
  cookieName: string,
  handler: SessionHandler,
): RequestHandler {
  return (req, res, next) => {
    let tenant: TenantInfo;

    try {
      tenant = requireTenant(req);
    } catch (error) {
      next(error);
      return;
    }

    const token = readCookie(req.headers.cookie, cookieName);

    if (token === undefined || token === '') {
      next(new UnauthenticatedError());
      return;
    }

    void withTenant(tenant.id, async (tx) => {
      const session = await validate(tx, token);

      if (session === null) {
        // Se lanza DENTRO de la transaccion a proposito: asi se revierte
        // cualquier escritura que la validacion hubiera hecho (por ejemplo el
        // `lastUsedAt`) ante una sesion que no sirve.
        throw new UnauthenticatedError();
      }

      return handler({ req, tx, tenant, session });
    }).then(
      (result) => {
        send(res, result);
      },
      (error: unknown) => {
        next(error);
      },
    );
  };
}
