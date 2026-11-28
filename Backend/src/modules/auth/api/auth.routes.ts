import { Router } from 'express';

import {
  clearSessionCookie,
  csrfGuard,
  loginRateLimitPerAccount,
  loginRateLimitPerIp,
  sessionRoute,
  setSessionCookie,
  tenantCookiePath,
  tenantFromSlug,
  tenantRoute,
  validate,
} from '../../../shared/http/index.js';
import type { Tx } from '../../../shared/db/index.js';
import type { SessionHandler, SessionInfo } from '../../../shared/http/index.js';
import type { ActivateAccount } from '../application/activate-account.js';
import type { GetMe } from '../application/get-me.js';
import type { Login } from '../application/login.js';
import type { Logout } from '../application/logout.js';
import { SESSION_COOKIE_NAME } from '../domain/session.js';

import { activateSchema, loginSchema } from './auth.schemas.js';

/**
 * Rutas de autenticacion, bajo `/l/:slug/api/v1/auth`.
 *
 * El path lleva el slug del local porque la cookie de sesion lleva ese path:
 * asi el navegador no manda la sesion de un local a las rutas de otro.
 *
 * docs/Backend: "Convenciones y versionado" y "Endpoints por modulo".
 */

export interface AuthRoutesDeps {
  readonly resolveTenant: (
    slug: string,
  ) => Promise<{ id: string; status: string } | null>;
  readonly validateSession: (tx: Tx, token: string) => Promise<SessionInfo | null>;
  readonly activateAccount: ActivateAccount;
  readonly login: Login;
  readonly logout: Logout;
  readonly getMe: GetMe;
}

export function authRoutes(deps: AuthRoutesDeps): Router {
  const router = Router();

  const protegida = (handler: SessionHandler) =>
    sessionRoute(deps.validateSession, SESSION_COOKIE_NAME, handler);

  // Todo lo que sigue cuelga del slug del local.
  //
  // mergeParams para que `:slug` llegue tambien a los handlers de este router:
  // sin eso, un router hijo de Express no ve los params del padre.
  const local = Router({ mergeParams: true });

  // El CSRF se verifica en TODAS las escrituras de este router, incluido el
  // login: existe el CSRF de login (forzar a alguien a entrar con la cuenta del
  // atacante), asi que no es una ruta publica en el sentido de "sin verificar".
  local.use(csrfGuard());

  /** `POST /auth/activate` — publico, con el token del link de un solo uso. */
  local.post(
    '/auth/activate',
    validate({ body: activateSchema }),
    tenantRoute(async ({ req, tx }) => {
      const body = req.body as { token: string; password: string };

      await deps.activateAccount(tx, body);

      // No se crea sesion: el usuario entra con su clave nueva por el login.
      // Asi se comprueba que la clave quedo bien y el flujo es uno solo.
      return { status: 204 };
    }),
  );

  /** `POST /auth/login` — publico. Crea la sesion y fija la cookie. */
  local.post(
    '/auth/login',
    loginRateLimitPerIp(),
    validate({ body: loginSchema }),
    loginRateLimitPerAccount(),
    tenantRoute(async ({ req, tx, tenant }) => {
      const body = req.body as { login: string; password: string };

      const result = await deps.login(tx, {
        tenantId: tenant.id,
        tenantStatus: tenant.status,
        login: body.login,
        password: body.password,
        // Solo para que el usuario reconozca sus sesiones en pantalla. Nunca
        // se guarda la IP.
        device: req.headers['user-agent']?.slice(0, 200) ?? null,
      });

      return {
        status: 200,
        body: {
          mustChangePassword: result.mustChangePassword,
          expiresAt: result.expiresAt.toISOString(),
        },
        // La cookie se fija recien cuando la transaccion se confirmo: no se le
        // entrega al cliente una sesion que podria no existir.
        beforeSend: (res) => {
          setSessionCookie(res, SESSION_COOKIE_NAME, result.token, {
            path: tenantCookiePath(tenant.slug),
            maxAgeSeconds: result.ttlSeconds,
          });
        },
      };
    }),
  );

  /** `POST /auth/logout` — revoca la sesion y borra la cookie. */
  local.post(
    '/auth/logout',
    protegida(async ({ tx, tenant, session }) => {
      await deps.logout(tx, session.id);

      return {
        status: 204,
        // El path tiene que ser el MISMO con el que se fijo, o el navegador
        // ignora el borrado y la cookie queda viva en el cliente.
        beforeSend: (res) => {
          clearSessionCookie(res, SESSION_COOKIE_NAME, tenantCookiePath(tenant.slug));
        },
      };
    }),
  );

  /** `GET /auth/me` — lo primero que pide el frontend. */
  local.get(
    '/auth/me',
    protegida(async ({ tx, session }) => {
      const me = await deps.getMe(tx, session.userId);

      return {
        status: 200,
        body: me,
        // Sin cache: los permisos cambian y un cambio de rol tiene que verse en
        // la proxima carga, no cuando al navegador se le ocurra.
        beforeSend: (res) => {
          res.setHeader('Cache-Control', 'no-store');
        },
      };
    }),
  );

  // tenantFromSlug resuelve el slug ANTES de cualquier handler: es lo que le da
  // a la transaccion su contexto de tenant.
  router.use('/l/:slug/api/v1', tenantFromSlug(deps.resolveTenant), local);

  return router;
}
