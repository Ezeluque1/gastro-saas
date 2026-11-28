// Interfaz publica del modulo `auth`.
export { authModule, createAuthModule } from './auth.module.js';
export type { AuthModule } from './auth.module.js';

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

export type { MeResponse } from './application/get-me.js';
export type { LoginResult } from './application/login.js';
