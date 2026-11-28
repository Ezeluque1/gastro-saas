import type { Tx } from '../../../shared/db/index.js';
import { InvalidCredentialsError } from '../../../shared/errors/index.js';
import { sessionTtlSeconds, tenantAllowsLogin } from '../domain/session.js';
import type { SessionRepository } from '../domain/session.repository.js';

/**
 * Caso de uso: iniciar sesion.
 *
 * Las reglas que no se negocian, todas del documento:
 *
 *  - **El mismo error en todos los casos de fallo.** Local inexistente,
 *    usuario inexistente, clave incorrecta, cuenta sin activar y cuenta dada
 *    de baja responden identico: 401 invalid_credentials. Asi no se pueden
 *    enumerar ni locales ni cuentas.
 *  - **Se verifica la clave igual cuando el usuario no existe**, contra un
 *    hash senuelo. Sin eso, el tiempo de respuesta delata que la cuenta no
 *    existe y el "mismo error" deja de servir para nada.
 *  - **Token nuevo en cada login**, nunca se reutiliza uno anterior: es la
 *    defensa contra fijacion de sesion.
 *
 * docs/Backend: "Autenticacion", "Login y consultas fuera de RLS" y la tabla
 * de codigos de error.
 */

export interface LoginDeps {
  readonly sessions: SessionRepository;
  readonly verifyPassword: (hash: string, password: string) => Promise<boolean>;
  readonly verifyAgainstDecoy: (password: string) => Promise<false>;
  readonly needsRehash: (hash: string) => boolean;
  readonly hashPassword: (password: string) => Promise<string>;
  readonly generateToken: () => string;
  readonly hashToken: (token: string) => string;
}

export interface LoginResult {
  readonly sessionId: string;
  /** Se devuelve una sola vez, para la cookie. En la base queda su hash. */
  readonly token: string;
  readonly expiresAt: Date;
  readonly ttlSeconds: number;
  readonly userId: string;
  /** El frontend tiene que mandarlo a elegir una clave propia. */
  readonly mustChangePassword: boolean;
}

export function makeLogin(deps: LoginDeps) {
  return async function login(
    tx: Tx,
    input: {
      tenantId: string;
      tenantStatus: string;
      login: string;
      password: string;
      device: string | null;
    },
    now = new Date(),
  ): Promise<LoginResult> {
    // Un local cancelado no deja entrar a nadie. Se chequea ANTES de tocar la
    // clave, pero el error es el mismo de siempre: que el local este cancelado
    // no es informacion que haya que dar en el login.
    if (!tenantAllowsLogin(input.tenantStatus)) {
      await deps.verifyAgainstDecoy(input.password);
      throw new InvalidCredentialsError();
    }

    const user = await deps.sessions.findUserByLogin(tx, input.login);

    // Usuario inexistente: se gasta el mismo tiempo que una verificacion real.
    if (user === null) {
      await deps.verifyAgainstDecoy(input.password);
      throw new InvalidCredentialsError();
    }

    // Cuenta sin activar (sin hash) o dada de baja: tambien se gasta el tiempo,
    // para que no se distingan de una clave incorrecta.
    if (!user.active || user.passwordHash === null) {
      await deps.verifyAgainstDecoy(input.password);
      throw new InvalidCredentialsError();
    }

    const ok = await deps.verifyPassword(user.passwordHash, input.password);
    if (!ok) throw new InvalidCredentialsError();

    // Una clave temporal vencida no sirve para entrar.
    if (
      user.passwordExpiresAt !== null &&
      user.passwordExpiresAt.getTime() <= now.getTime()
    ) {
      throw new InvalidCredentialsError();
    }

    // Unico momento en que se tiene la clave en claro: si los parametros de
    // argon2 subieron desde que se guardo, se regraba con los nuevos.
    if (deps.needsRehash(user.passwordHash)) {
      await deps.sessions.updatePasswordHash(tx, {
        userId: user.id,
        passwordHash: await deps.hashPassword(input.password),
      });
    }

    const ttlSeconds = sessionTtlSeconds(user.roleTemplateKeys);
    const token = deps.generateToken();
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

    const sessionId = await deps.sessions.createSession(tx, {
      tenantId: input.tenantId,
      userId: user.id,
      tokenHash: deps.hashToken(token),
      expiresAt,
      device: input.device,
    });

    return {
      sessionId,
      token,
      expiresAt,
      ttlSeconds,
      userId: user.id,
      mustChangePassword: user.mustChangePassword,
    };
  };
}

export type Login = ReturnType<typeof makeLogin>;
