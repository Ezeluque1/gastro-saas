import type { Tx } from '../../../shared/db/index.js';
import {
  InvalidCredentialsError,
  UnauthenticatedError,
  ValidationError,
} from '../../../shared/errors/index.js';
import { isPermission, resolveEffectivePermissions } from '../../users/index.js';
import type { Permission, RoleAssignment } from '../../users/index.js';
import { passwordChangedEmail } from '../domain/emails.js';
import type { MeRepository } from '../domain/me.repository.js';
import { sessionTtlSeconds, tenantAllowsLogin } from '../domain/session.js';
import type { SessionRepository } from '../domain/session.repository.js';

/**
 * Casos de uso del modulo `auth`.
 *
 * Recibe por constructor los puertos de `domain/` y las primitivas de
 * criptografia, nunca las implementaciones concretas: eso es lo que permite
 * probar el service con dobles y mantener la dependencia apuntando hacia
 * adentro. No instancia nada; eso pasa solo en `auth.module.ts`.
 *
 * No conoce `req` ni `res`: todo lo HTTP vive en `api/`.
 *
 * docs/Backend: "Autenticacion", "Login y consultas fuera de RLS" y la tabla de
 * codigos de error.
 */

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

export interface MeResponse {
  readonly user: {
    readonly id: string;
    readonly login: string;
    readonly name: string;
    readonly email: string | null;
    readonly emailVerified: boolean;
    readonly mustChangePassword: boolean;
  };
  readonly tenant: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly status: string;
    readonly timezone: string;
    readonly businessDayCutoff: string;
  };
  readonly branches: readonly {
    readonly id: string | null;
    readonly name: string | null;
    readonly roleId: string;
    readonly roleName: string;
  }[];
  readonly permissions: {
    /** Valen en todas las sucursales. */
    readonly tenantWide: readonly string[];
    /** Por sucursal, sin repetir los de alcance total. */
    readonly byBranch: Readonly<Record<string, readonly string[]>>;
    readonly isOwner: boolean;
  };
}

/** Primitivas de criptografia que el service necesita, como puerto. */
export interface AuthCrypto {
  readonly hashPassword: (password: string) => Promise<string>;
  readonly verifyPassword: (hash: string, password: string) => Promise<boolean>;
  readonly verifyAgainstDecoy: (password: string) => Promise<false>;
  readonly needsRehash: (hash: string) => boolean;
  readonly generateToken: () => string;
  readonly hashToken: (token: string) => string;
}

/**
 * Un token invalido, vencido o ya usado da SIEMPRE el mismo error.
 *
 * No se distingue a proposito: distinguir "vencido" de "inexistente" le
 * confirmaria a alguien con un link filtrado que el link era real.
 */
function tokenInvalido(): ValidationError {
  return new ValidationError(
    [
      {
        pointer: '/token',
        code: 'invalid_activation_token',
        detail: 'El link de activacion no es valido o ya se uso.',
      },
    ],
    'El link de activacion no es valido o ya se uso. Pedi uno nuevo.',
  );
}

/**
 * Lo que hay que mandar por email una vez confirmada la transaccion.
 *
 * El caso de uso NO manda el email: devuelve lo que habria que mandar y el
 * controller lo dispara en `afterCommit`. Asi el service no depende del
 * transporte y un aviso nunca sale por una operacion que se revirtio.
 */
export interface PendingEmail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

export interface ChangePasswordResult {
  /** Cuantas sesiones se cerraron, sin contar la actual. */
  readonly revokedSessions: number;
  /** `null` si el usuario no tiene email verificado: no se le avisa a nadie. */
  readonly notice: PendingEmail | null;
}

/**
 * La clave actual no coincide.
 *
 * Es un 400 de campo y no un 401: el usuario YA tiene sesion valida, y un 401
 * lo mandaria de vuelta al login en el medio de un cambio de clave. Tampoco
 * filtra nada, porque se esta verificando contra si mismo.
 */
function claveActualIncorrecta(): ValidationError {
  return new ValidationError(
    [
      {
        pointer: '/currentPassword',
        code: 'invalid_current_password',
        detail: 'La contrasena actual no es correcta.',
      },
    ],
    'La contrasena actual no es correcta.',
  );
}

export class AuthService {
  constructor(
    private readonly sessions: SessionRepository,
    private readonly me: MeRepository,
    private readonly crypto: AuthCrypto,
  ) {}

  /**
   * Activa la cuenta con el link de un solo uso.
   *
   * Reemplaza a mandarle una clave temporal al Dueno: con un link, el
   * administrador que dio de alta el local nunca conoce su clave. El mismo
   * link verifica el email, y eso es lo que despues le permite recuperar la
   * clave por su cuenta.
   */
  async activateAccount(
    tx: Tx,
    input: { token: string; password: string },
    now = new Date(),
  ): Promise<{ userId: string }> {
    // Se busca por el HASH: el token en claro no esta en la base.
    const tokenHash = this.crypto.hashToken(input.token);
    const user = await this.sessions.findUserByActivationTokenHash(tx, tokenHash);

    if (user === null) throw tokenInvalido();

    if (
      user.activationExpiresAt === null ||
      user.activationExpiresAt.getTime() <= now.getTime()
    ) {
      throw tokenInvalido();
    }

    const passwordHash = await this.crypto.hashPassword(input.password);

    // El update esta condicionado a que el token siga puesto, asi que dos
    // activaciones con el mismo link no pueden pasar las dos: la segunda
    // cambia 0 filas.
    const changed = await this.sessions.activateUser(tx, {
      userId: user.id,
      passwordHash,
      verifyEmail: true,
    });

    if (changed === 0) throw tokenInvalido();

    return { userId: user.id };
  }

  /**
   * Inicia sesion.
   *
   * Las reglas que no se negocian: el MISMO error en todos los casos de fallo,
   * verificar la clave igual cuando el usuario no existe (contra un hash
   * senuelo, para que el tiempo no delate que cuentas hay), y un token nuevo
   * en cada login.
   */
  async login(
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
      await this.crypto.verifyAgainstDecoy(input.password);
      throw new InvalidCredentialsError();
    }

    const user = await this.sessions.findUserByLogin(tx, input.login);

    // Usuario inexistente: se gasta el mismo tiempo que una verificacion real.
    if (user === null) {
      await this.crypto.verifyAgainstDecoy(input.password);
      throw new InvalidCredentialsError();
    }

    // Cuenta sin activar (sin hash) o dada de baja: tambien se gasta el tiempo,
    // para que no se distingan de una clave incorrecta.
    if (!user.active || user.passwordHash === null) {
      await this.crypto.verifyAgainstDecoy(input.password);
      throw new InvalidCredentialsError();
    }

    const ok = await this.crypto.verifyPassword(user.passwordHash, input.password);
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
    if (this.crypto.needsRehash(user.passwordHash)) {
      await this.sessions.updatePasswordHash(tx, {
        userId: user.id,
        passwordHash: await this.crypto.hashPassword(input.password),
      });
    }

    const ttlSeconds = sessionTtlSeconds(user.roleTemplateKeys);
    const token = this.crypto.generateToken();
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

    const sessionId = await this.sessions.createSession(tx, {
      tenantId: input.tenantId,
      userId: user.id,
      tokenHash: this.crypto.hashToken(token),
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
  }

  /**
   * Cierra la sesion actual.
   *
   * Marca `revoked_at` y nada mas: la fila se conserva para el historial de
   * sesiones y para auditoria. Es idempotente.
   */
  async logout(tx: Tx, sessionId: string): Promise<void> {
    await this.sessions.revokeSession(tx, sessionId);
  }

  /**
   * Cambia la clave del usuario que esta logueado.
   *
   * Pide la clave actual para cualquier rol, como fija el documento: una sesion
   * robada no alcanza para quedarse con la cuenta.
   *
   * Cierra las DEMAS sesiones y conserva la actual. Importa por las sesiones
   * largas del repartidor: si cambiar la clave cerrara tambien la propia, el
   * usuario terminaria afuera justo despues de asegurar su cuenta.
   */
  async changePassword(
    tx: Tx,
    input: {
      userId: string;
      sessionId: string;
      currentPassword: string;
      newPassword: string;
    },
  ): Promise<ChangePasswordResult> {
    const user = await this.sessions.findUserById(tx, input.userId);

    // La sesion era valida pero el usuario ya no esta, igual que en getMe().
    if (user?.passwordHash == null) throw new UnauthenticatedError();

    const ok = await this.crypto.verifyPassword(user.passwordHash, input.currentPassword);
    if (!ok) throw claveActualIncorrecta();

    // Repetir la misma clave no es un cambio: dejarlo pasar daria una
    // confirmacion falsa de que la cuenta quedo mas segura.
    if (input.currentPassword === input.newPassword) {
      throw new ValidationError(
        [
          {
            pointer: '/newPassword',
            code: 'same_password',
            detail: 'La clave nueva tiene que ser distinta de la actual.',
          },
        ],
        'Elegi una clave distinta de la que tenias.',
      );
    }

    await this.sessions.setPassword(tx, {
      userId: user.id,
      passwordHash: await this.crypto.hashPassword(input.newPassword),
    });

    const revokedSessions = await this.sessions.revokeOtherSessionsOf(tx, {
      userId: user.id,
      exceptSessionId: input.sessionId,
    });

    // El aviso se manda incluso cuando el cambio fue legitimo: es la senal que
    // le permite al Dueno enterarse si no fue el.
    const notice =
      user.email !== null && user.emailVerified
        ? {
            to: user.email,
            ...passwordChangedEmail({ name: user.name, tenantName: user.tenantName }),
          }
        : null;

    return { revokedSessions, notice };
  }

  /**
   * Arma la respuesta de `GET /auth/me`.
   *
   * Es lo PRIMERO que pide el frontend: con esto arma el menu, decide que
   * botones muestra y sabe en que zona horaria interpretar las fechas. Por eso
   * devuelve los permisos efectivos ya resueltos y no los roles crudos: el
   * frontend no tiene que reimplementar las reglas de alcance.
   */
  async getMe(tx: Tx, userId: string): Promise<MeResponse> {
    const data = await this.me.load(tx, userId);

    // La sesion era valida pero el usuario ya no esta. Puede pasar si se lo dio
    // de baja entre dos requests; dar de baja revoca las sesiones, asi que es
    // una carrera corta, pero si llega aca no es un 500.
    if (data === null) throw new UnauthenticatedError();

    const assignments: RoleAssignment[] = data.assignments.map((a) => ({
      branchId: a.branchId,
      roleId: a.roleId,
      roleName: a.roleName,
      templateKey: a.templateKey,
      // Los codigos vienen de la base como texto: se filtran contra el catalogo
      // en codigo, asi un permiso que quedo en una fila vieja y ya no existe no
      // se le concede a nadie.
      permissions: a.permissions.filter((p): p is Permission => isPermission(p)),
    }));

    const effective = resolveEffectivePermissions(assignments);

    return {
      user: data.user,
      tenant: {
        id: data.tenant.id,
        name: data.tenant.name,
        slug: data.tenant.slug,
        status: data.tenant.status,
        timezone: data.settings.timezone,
        businessDayCutoff: data.settings.businessDayCutoff,
      },
      branches: data.assignments.map((a) => ({
        id: a.branchId,
        name: a.branchName,
        roleId: a.roleId,
        roleName: a.roleName,
      })),
      permissions: {
        tenantWide: effective.tenantWide,
        byBranch: effective.byBranch,
        isOwner: effective.isOwner,
      },
    };
  }
}
