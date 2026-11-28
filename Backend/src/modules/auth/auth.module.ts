import type { Router } from 'express';

import {
  generateToken,
  hashPassword,
  hashToken,
  needsRehash,
  verifyAgainstDecoy,
  verifyPassword,
} from '../../shared/crypto/index.js';
import type { Tx } from '../../shared/db/index.js';
import type { SessionInfo } from '../../shared/http/index.js';
import { tenantsModule } from '../tenants/index.js';

import { authRoutes } from './api/auth.routes.js';
import {
  makeActivateAccount,
  type ActivateAccount,
} from './application/activate-account.js';
import { makeGetMe, type GetMe } from './application/get-me.js';
import { makeLogin, type Login } from './application/login.js';
import { makeLogout, type Logout } from './application/logout.js';
import { isSessionUsable } from './domain/session.js';
import { prismaMeRepository } from './infrastructure/prisma-me.repository.js';
import { prismaSessionRepository } from './infrastructure/prisma-session.repository.js';

/**
 * Configuracion del modulo `auth`.
 *
 * Unico lugar donde `application/` e `infrastructure/` se encuentran, y donde
 * se inyectan las primitivas de `shared/crypto`.
 */
export interface AuthModule {
  readonly routes: Router;
  readonly activateAccount: ActivateAccount;
  readonly login: Login;
  readonly logout: Logout;
  readonly getMe: GetMe;
  /** Lo usan las rutas protegidas de todos los modulos, desde la fase 2. */
  readonly validateSession: (tx: Tx, token: string) => Promise<SessionInfo | null>;
}

export function createAuthModule(): AuthModule {
  const sessions = prismaSessionRepository;

  const activateAccount = makeActivateAccount({ sessions, hashPassword, hashToken });

  const login = makeLogin({
    sessions,
    verifyPassword,
    verifyAgainstDecoy,
    needsRehash,
    hashPassword,
    generateToken,
    hashToken,
  });

  const logout = makeLogout(sessions);
  const getMe = makeGetMe(prismaMeRepository);

  /**
   * Valida el token de la cookie dentro de la transaccion del local.
   *
   * Que corra con RLS puesto es lo que hace que un token de otro local no
   * aparezca: no se puede saber si un token sirve en otro lado.
   */
  const validateSession = async (tx: Tx, token: string): Promise<SessionInfo | null> => {
    const session = await sessions.findSessionByTokenHash(tx, hashToken(token));

    // Una sesion de soporte (fase 8) no tiene user_id: no sirve para estas rutas.
    if (session?.userId == null) return null;
    if (!isSessionUsable(session)) return null;

    // Deja rastro de uso para la pantalla de sesiones activas (fase 1.4).
    await sessions.touchSession(tx, session.id);

    return { id: session.id, userId: session.userId };
  };

  const routes = authRoutes({
    resolveTenant: (slug) => tenantsModule.service.resolveBySlug(slug),
    validateSession,
    activateAccount,
    login,
    logout,
    getMe,
  });

  return { routes, activateAccount, login, logout, getMe, validateSession };
}

export const authModule = createAuthModule();
