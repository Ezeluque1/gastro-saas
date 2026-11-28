import type { Request, RequestHandler, Response } from 'express';

import { withTenant, type Tx } from '../db/index.js';
import { NotFoundError, UnauthenticatedError } from '../errors/index.js';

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
 * Por eso la transaccion la abre un envoltorio del handler. El efecto es el que
 * el documento busca: UNA transaccion por request, con `app.tenant_id` fijado,
 * y el handler recibe el `tx` ya listo. Si se abrieran dos, la segunda no veria
 * lo que escribio la primera.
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
}

export interface TenantContext {
  readonly req: Request;
  readonly res: Response;
  readonly tx: Tx;
  readonly tenant: TenantInfo;
}

export interface SessionContext extends TenantContext {
  readonly session: SessionInfo;
}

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

/**
 * Envuelve un handler que necesita el local pero no una sesion: login,
 * activacion.
 *
 * Abre la transaccion con `app.tenant_id` ya fijado, asi que todo lo que haga
 * el handler queda limitado a ese local por RLS.
 */
export function tenantRoute(
  handler: (ctx: TenantContext) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    let tenant: TenantInfo;

    try {
      tenant = requireTenant(req);
    } catch (error) {
      next(error);
      return;
    }

    void withTenant(tenant.id, async (tx) => handler({ req, res, tx, tenant })).then(
      () => {
        // La respuesta la manda el handler.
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
  handler: (ctx: SessionContext) => Promise<void>,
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

      await handler({ req, res, tx, tenant, session });
    }).then(
      () => {
        // La respuesta la manda el handler.
      },
      (error: unknown) => {
        next(error);
      },
    );
  };
}
