import { Router } from 'express';

import type { Tx } from '../../../shared/db/index.js';
import {
  csrfGuard,
  loginRateLimitPerAccount,
  loginRateLimitPerIp,
  passwordResetConfirmLimit,
  passwordResetRequestLimit,
  sessionRoute,
  tenantFromSlug,
  tenantRoute,
  tenantWriteGuard,
  validate,
} from '../../../shared/http/index.js';
import type { SessionHandler, SessionInfo } from '../../../shared/http/index.js';
import { SESSION_COOKIE_NAME } from '../domain/session.js';

import type { AuthController } from './auth.controller.js';
import {
  activateSchema,
  changePasswordSchema,
  loginSchema,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  sessionIdParamsSchema,
} from './auth.schemas.js';

/**
 * Rutas de autenticacion, bajo `/l/:slug/api/v1/auth`.
 *
 * Solo define rutas y asocia middlewares con los metodos del controller. Nada
 * de logica ni de armado de respuestas: eso es del controller.
 *
 * El path lleva el slug del local porque la cookie de sesion lleva ese path:
 * asi el navegador no manda la sesion de un local a las rutas de otro.
 *
 * docs/Backend: "Convenciones y versionado" y "Endpoints por modulo".
 */

export interface AuthRouterDeps {
  readonly resolveTenant: (
    slug: string,
  ) => Promise<{ id: string; status: string } | null>;
  readonly validateSession: (tx: Tx, token: string) => Promise<SessionInfo | null>;
}

export function authRouter(controller: AuthController, deps: AuthRouterDeps): Router {
  const router = Router();

  const protegida = (handler: SessionHandler) =>
    sessionRoute(deps.validateSession, SESSION_COOKIE_NAME, handler);

  // Todo lo que sigue cuelga del slug del local.
  //
  // mergeParams para que `:slug` llegue tambien a los handlers de este router:
  // sin eso, un router hijo de Express no ve los params del padre, y el limite
  // de intentos terminaba compartiendo contador entre todos los locales.
  const local = Router({ mergeParams: true });

  // El CSRF se verifica en TODAS las escrituras de este router, incluido el
  // login: existe el CSRF de login (forzar a alguien a entrar con la cuenta del
  // atacante), asi que no es una ruta publica en el sentido de "sin verificar".
  local.use(csrfGuard());

  // El unico endpoint de auth detras del guard de local suspendido: un local
  // suspendido no incorpora usuarios nuevos. El resto queda exento a proposito
  // (entrar, salir, cambiar la clave y cerrar sesiones tienen que seguir
  // funcionando), y el detalle esta en shared/http/tenant-write-guard.ts.
  local.post(
    '/auth/activate',
    tenantWriteGuard(),
    validate({ body: activateSchema }),
    tenantRoute(controller.activate),
  );

  local.post(
    '/auth/login',
    loginRateLimitPerIp(),
    validate({ body: loginSchema }),
    loginRateLimitPerAccount(),
    tenantRoute(controller.login),
  );

  local.post('/auth/logout', protegida(controller.logout));

  local.get('/auth/me', protegida(controller.me));

  local.post(
    '/auth/change-password',
    validate({ body: changePasswordSchema }),
    protegida(controller.changePassword),
  );

  local.get('/auth/sessions', protegida(controller.listSessions));

  local.delete(
    '/auth/sessions/:id',
    validate({ params: sessionIdParamsSchema }),
    protegida(controller.closeSession),
  );

  // El limite va DESPUES de validar, para que su contador se lleve por el email
  // ya normalizado y no por lo que vino en el cuerpo.
  local.post(
    '/auth/password-reset/request',
    validate({ body: passwordResetRequestSchema }),
    passwordResetRequestLimit(),
    tenantRoute(controller.requestPasswordReset),
  );

  local.post(
    '/auth/password-reset/confirm',
    validate({ body: passwordResetConfirmSchema }),
    passwordResetConfirmLimit(),
    tenantRoute(controller.confirmPasswordReset),
  );

  // tenantFromSlug resuelve el slug ANTES de cualquier handler: es lo que le da
  // a la transaccion su contexto de tenant.
  router.use('/l/:slug/api/v1', tenantFromSlug(deps.resolveTenant), local);

  return router;
}
