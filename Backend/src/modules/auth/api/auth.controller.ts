import {
  clearSessionCookie,
  problemResult,
  setSessionCookie,
  tenantCookiePath,
} from '../../../shared/http/index.js';
import type { EmailSender } from '../../../shared/email/index.js';
import type { SessionHandler, TenantHandler } from '../../../shared/http/index.js';
import { invalidResetCodeError } from '../application/auth.service.js';
import type { AuthService } from '../application/auth.service.js';
import { SESSION_COOKIE_NAME } from '../domain/session.js';

/**
 * Controller de autenticacion.
 *
 * Traduce la request a una llamada al service y el resultado a una respuesta
 * HTTP. No tiene reglas de negocio ni toca la base: eso vive en el service y
 * en el repository.
 *
 * **Devuelve la respuesta, no la escribe.** El contexto que recibe no trae
 * `res`, y eso es a proposito: escribir la respuesta adentro de la transaccion
 * la mandaba ANTES del commit, con lo que el cliente recibia un 200 y su cookie
 * de sesion mientras la transaccion todavia podia revertirse. Rompio el CI y se
 * arreglo en el commit 46efbe6. Las cookies y cabeceras van en `beforeSend`,
 * que corre con la transaccion ya confirmada.
 *
 * Los metodos son propiedades con arrow function para que `this` no se pierda
 * al pasarlos al router como `controller.login`.
 */
export class AuthController {
  constructor(
    private readonly service: AuthService,
    private readonly email: EmailSender,
  ) {}

  /** `POST /auth/activate` — activa la cuenta con el token del link. */
  activate: TenantHandler = async ({ req, tx }) => {
    const body = req.body as { token: string; password: string };

    await this.service.activateAccount(tx, body);

    // No se crea sesion: el usuario entra con su clave nueva por el login.
    // Asi se comprueba que la clave quedo bien y el flujo es uno solo.
    return { status: 204 };
  };

  /** `POST /auth/login` — crea la sesion y fija la cookie. */
  login: TenantHandler = async ({ req, tx, tenant }) => {
    const body = req.body as { login: string; password: string };

    const result = await this.service.login(tx, {
      tenantId: tenant.id,
      tenantStatus: tenant.status,
      login: body.login,
      password: body.password,
      // Solo para que el usuario reconozca sus sesiones en pantalla. Nunca se
      // guarda la IP.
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
  };

  /** `POST /auth/logout` — revoca la sesion y borra la cookie. */
  logout: SessionHandler = async ({ tx, tenant, session }) => {
    await this.service.logout(tx, session.id);

    return {
      status: 204,
      // El path tiene que ser el MISMO con el que se fijo, o el navegador
      // ignora el borrado y la cookie queda viva en el cliente.
      beforeSend: (res) => {
        clearSessionCookie(res, SESSION_COOKIE_NAME, tenantCookiePath(tenant.slug));
      },
    };
  };

  /** `POST /auth/change-password` — cambia la clave propia. */
  changePassword: SessionHandler = async ({ req, tx, session }) => {
    const body = req.body as { currentPassword: string; newPassword: string };

    const result = await this.service.changePassword(tx, {
      userId: session.userId,
      sessionId: session.id,
      currentPassword: body.currentPassword,
      newPassword: body.newPassword,
    });

    const notice = result.notice;

    return {
      status: 200,
      body: { revokedSessions: result.revokedSessions },
      // El aviso sale con la clave nueva ya confirmada: avisar de un cambio que
      // despues se revierte seria peor que no avisar.
      ...(notice === null ? {} : { afterCommit: () => this.email.send(notice) }),
    };
  };

  /** `POST /auth/password-reset/request` — emite el codigo de recuperacion. */
  requestPasswordReset: TenantHandler = async ({ req, tx, tenant }) => {
    const body = req.body as { email: string };

    const mail = await this.service.requestPasswordReset(tx, {
      tenantId: tenant.id,
      email: body.email,
    });

    return {
      // SIEMPRE 202 con el mismo mensaje, exista o no la cuenta. Es lo que
      // evita usar este endpoint para averiguar que emails son Duenos.
      status: 202,
      body: {
        message:
          'Si el email corresponde a un Dueno de este local, te mandamos un codigo.',
      },
      ...(mail === null ? {} : { afterCommit: () => this.email.send(mail) }),
    };
  };

  /** `POST /auth/password-reset/confirm` — canjea el codigo y fija la clave. */
  confirmPasswordReset: TenantHandler = async ({ req, tx }) => {
    const body = req.body as { email: string; code: string; newPassword: string };

    const result = await this.service.confirmPasswordReset(tx, body);

    // El error se DEVUELVE y no se lanza: lanzarlo revertiria la transaccion y
    // con ella el intento fallido que se acaba de contar, con lo que el limite
    // de cinco intentos no se aplicaria nunca.
    if (!result.ok) return problemResult(req, invalidResetCodeError());

    const notice = result.notice;

    return {
      status: 204,
      ...(notice === null ? {} : { afterCommit: () => this.email.send(notice) }),
    };
  };

  /** `GET /auth/sessions` — las sesiones propias que todavia sirven. */
  listSessions: SessionHandler = async ({ tx, session }) => {
    const data = await this.service.listOwnSessions(tx, {
      userId: session.userId,
      currentSessionId: session.id,
    });

    return {
      status: 200,
      body: { data },
      // Sin cache: cerrar una sesion tiene que verse en la proxima carga.
      beforeSend: (res) => {
        res.setHeader('Cache-Control', 'no-store');
      },
    };
  };

  /** `DELETE /auth/sessions/:id` — cierra una sesion propia. */
  closeSession: SessionHandler = async ({ req, tx, session }) => {
    const params = req.params as { id: string };

    await this.service.closeOwnSession(tx, {
      userId: session.userId,
      sessionId: params.id,
    });

    return { status: 204 };
  };

  /** `GET /auth/me` — lo primero que pide el frontend. */
  me: SessionHandler = async ({ tx, session }) => {
    const me = await this.service.getMe(tx, session.userId);

    return {
      status: 200,
      body: me,
      // Sin cache: los permisos cambian y un cambio de rol tiene que verse en
      // la proxima carga, no cuando al navegador se le ocurra.
      beforeSend: (res) => {
        res.setHeader('Cache-Control', 'no-store');
      },
    };
  };
}
