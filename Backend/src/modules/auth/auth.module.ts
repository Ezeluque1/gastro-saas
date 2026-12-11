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
import { LoggingEmailSender } from '../../shared/email/index.js';
import type { SessionInfo } from '../../shared/http/index.js';
import { tenantsModule } from '../tenants/index.js';

import { AuthController } from './api/auth.controller.js';
import { authRouter } from './api/auth.router.js';
import { AuthService } from './application/auth.service.js';
import { isSessionUsable } from './domain/session.js';
import type { SessionRepository } from './domain/session.repository.js';
import { PrismaMeRepository } from './infrastructure/prisma-me.repository.js';
import { PrismaPasswordResetRepository } from './infrastructure/prisma-password-reset.repository.js';
import { PrismaSessionRepository } from './infrastructure/prisma-session.repository.js';

/**
 * Configuracion del modulo `auth`.
 *
 * Unico lugar que instancia y conecta: repositories, service, controller y
 * router. El service solo conoce las interfaces de `domain/` y las primitivas
 * de criptografia como puerto.
 */
export interface AuthModule {
  readonly routes: Router;
  readonly service: AuthService;
  /** Lo usan las rutas protegidas de todos los modulos, desde la fase 2. */
  readonly validateSession: (tx: Tx, token: string) => Promise<SessionInfo | null>;
  /**
   * Cierra todas las sesiones de un usuario. Devuelve cuantas cerro.
   *
   * Lo necesita `users` para la baja, el restablecimiento de clave y
   * `DELETE /users/{id}/sessions` (fase 2.3). Se expone como funcion, igual que
   * `validateSession`, y lo cablea `src/app.ts`: si `users` importara este
   * modulo habria un ciclo, porque `auth` ya importa a `users` para calcular los
   * permisos de /auth/me.
   */
  readonly revokeAllSessionsOf: (tx: Tx, userId: string) => Promise<number>;
}

/**
 * Valida el token de la cookie dentro de la transaccion del local.
 *
 * Que corra con RLS puesto es lo que hace que un token de otro local no
 * aparezca: no se puede saber si un token sirve en otro lado.
 */
function makeValidateSession(sessions: SessionRepository) {
  return async (tx: Tx, token: string): Promise<SessionInfo | null> => {
    const session = await sessions.findSessionByTokenHash(tx, hashToken(token));

    // Una sesion de soporte (fase 8) no tiene user_id: no sirve para estas rutas.
    if (session?.userId == null) return null;
    if (!isSessionUsable(session)) return null;

    // Deja rastro de uso para la pantalla de sesiones activas (fase 1.4).
    await sessions.touchSession(tx, session.id);

    return {
      id: session.id,
      userId: session.userId,
      mustChangePassword: session.mustChangePassword,
    };
  };
}

export function createAuthModule(): AuthModule {
  const sessions = new PrismaSessionRepository();

  const service = new AuthService(
    sessions,
    new PrismaMeRepository(),
    {
      hashPassword,
      verifyPassword,
      verifyAgainstDecoy,
      needsRehash,
      generateToken,
      hashToken,
    },
    new PrismaPasswordResetRepository(),
  );

  const controller = new AuthController(service, new LoggingEmailSender());
  const validateSession = makeValidateSession(sessions);

  const routes = authRouter(controller, {
    resolveTenant: (slug) => tenantsModule.service.resolveBySlug(slug),
    validateSession,
  });

  return {
    routes,
    service,
    validateSession,
    revokeAllSessionsOf: (tx, userId) => sessions.revokeAllSessionsOf(tx, userId),
  };
}

export const authModule = createAuthModule();
