// Interfaz publica del modulo `auth`.
export { authModule, createAuthModule } from './auth.module.js';
export type { AuthModule } from './auth.module.js';

export { AuthService } from './application/auth.service.js';
export type { AuthCrypto, LoginResult, MeResponse } from './application/auth.service.js';

export { AuthController } from './api/auth.controller.js';
export { authRouter } from './api/auth.router.js';
export type { AuthRouterDeps } from './api/auth.router.js';

export {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  DEFAULT_SESSION_TTL_SECONDS,
  sessionTtlSeconds,
  isSessionUsable,
  tenantAllowsLogin,
} from './domain/session.js';
export type { ActiveSession } from './domain/session.js';

export { passwordSchema, activateSchema, loginSchema } from './api/auth.schemas.js';
export type { ActivateInput, LoginInput } from './api/auth.schemas.js';

// Los puertos, para poder inyectar dobles en una prueba.
export type { SessionRepository } from './domain/session.repository.js';
export type { MeRepository } from './domain/me.repository.js';
