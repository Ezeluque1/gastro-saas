import type { Tx } from '../../../shared/db/index.js';
import type {
  OwnSession,
  SessionRepository,
  UserForActivation,
  UserForLogin,
  UserForPasswordChange,
} from '../domain/session.repository.js';

/**
 * Implementacion de `SessionRepository` con Prisma Client.
 *
 * Todas las consultas corren dentro de la transaccion recibida, que ya tiene
 * `app.tenant_id` fijado. Eso tiene una consecuencia importante y deliberada:
 * buscar una sesion por su hash SOLO encuentra las del local de la URL. Un
 * token valido de otro local no aparece, y el login responde 401 igual que con
 * un token inventado — sin forma de averiguar que el token sirve en otro lado.
 */
export class PrismaSessionRepository implements SessionRepository {
  async findUserByLogin(tx: Tx, login: string): Promise<UserForLogin | null> {
    const user = await tx.user.findFirst({
      // El unique es (tenant_id, login), y el tenant lo pone RLS.
      where: { login, deletedAt: null },
      select: {
        id: true,
        login: true,
        name: true,
        email: true,
        passwordHash: true,
        mustChangePassword: true,
        passwordExpiresAt: true,
        active: true,
        branchRoles: { select: { role: { select: { templateKey: true } } } },
      },
    });

    if (user === null) return null;

    return {
      id: user.id,
      login: user.login,
      name: user.name,
      email: user.email,
      passwordHash: user.passwordHash,
      mustChangePassword: user.mustChangePassword,
      passwordExpiresAt: user.passwordExpiresAt,
      active: user.active,
      roleTemplateKeys: user.branchRoles.map((br) => br.role.templateKey),
    };
  }

  async findUserByActivationTokenHash(
    tx: Tx,
    tokenHash: string,
  ): Promise<UserForActivation | null> {
    const user = await tx.user.findFirst({
      where: { activationTokenHash: tokenHash, deletedAt: null, active: true },
      select: { id: true, activationExpiresAt: true },
    });

    return user;
  }

  async activateUser(
    tx: Tx,
    data: { userId: string; passwordHash: string; verifyEmail: boolean },
  ): Promise<number> {
    // Una sola sentencia condicionada a que el token siga puesto. Si dos
    // activaciones llegan con el mismo link, la segunda afecta 0 filas: el
    // `updateMany` con el filtro es lo que convierte "un solo uso" en una
    // garantia y no en una intencion.
    const { count } = await tx.user.updateMany({
      where: { id: data.userId, activationTokenHash: { not: null } },
      data: {
        passwordHash: data.passwordHash,
        activationTokenHash: null,
        activationExpiresAt: null,
        mustChangePassword: false,
        passwordExpiresAt: null,
        // El email se verifica con el mismo link de activacion.
        ...(data.verifyEmail ? { emailVerifiedAt: new Date() } : {}),
      },
    });

    return count;
  }

  async createSession(
    tx: Tx,
    data: {
      tenantId: string;
      userId: string;
      tokenHash: string;
      expiresAt: Date;
      device: string | null;
    },
  ): Promise<string> {
    const session = await tx.userSession.create({
      data: {
        tenantId: data.tenantId,
        userId: data.userId,
        kind: 'user',
        tokenHash: data.tokenHash,
        expiresAt: data.expiresAt,
        device: data.device,
        lastUsedAt: new Date(),
      },
      select: { id: true },
    });

    return session.id;
  }

  async findSessionByTokenHash(
    tx: Tx,
    tokenHash: string,
  ): Promise<{
    id: string;
    tenantId: string;
    userId: string | null;
    expiresAt: Date;
    revokedAt: Date | null;
    mustChangePassword: boolean;
  } | null> {
    const row = await tx.userSession.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        tenantId: true,
        userId: true,
        expiresAt: true,
        revokedAt: true,
        // Se trae con la sesion y no en una consulta aparte: es el mismo join
        // que la base iba a hacer igual, y asi el guard de clave temporal no
        // agrega una consulta por request.
        user: { select: { mustChangePassword: true } },
      },
    });

    if (row === null) return null;

    const { user, ...sesion } = row;

    return {
      ...sesion,
      // `false` si la sesion no tiene usuario: la de soporte (fase 8).
      mustChangePassword: user?.mustChangePassword ?? false,
    };
  }

  async revokeSession(tx: Tx, sessionId: string): Promise<void> {
    // updateMany y no update: si la sesion no existe o es de otro local, esto
    // afecta 0 filas en vez de lanzar. Cerrar sesion nunca deberia fallar.
    await tx.userSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async revokeAllSessionsOf(tx: Tx, userId: string): Promise<number> {
    const { count } = await tx.userSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    return count;
  }

  async revokeOtherSessionsOf(
    tx: Tx,
    data: { userId: string; exceptSessionId: string },
  ): Promise<number> {
    const { count } = await tx.userSession.updateMany({
      where: {
        userId: data.userId,
        id: { not: data.exceptSessionId },
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });

    return count;
  }

  async listActiveSessionsOf(
    tx: Tx,
    userId: string,
    now: Date,
  ): Promise<readonly OwnSession[]> {
    return tx.userSession.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: now } },
      // La mas usada primero: es la que el usuario reconoce, y la que va a
      // querer distinguir de las que no son suyas.
      orderBy: [{ lastUsedAt: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        device: true,
        lastUsedAt: true,
        createdAt: true,
        expiresAt: true,
      },
    });
  }

  async revokeOwnSession(
    tx: Tx,
    data: { userId: string; sessionId: string },
  ): Promise<number> {
    // El userId va en el WHERE: una sesion de otro usuario afecta 0 filas, y el
    // caso de uso responde 404. Sin la condicion aca, cualquiera con una sesion
    // podria cerrar las de sus companeros pasando un id.
    const { count } = await tx.userSession.updateMany({
      where: { id: data.sessionId, userId: data.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    return count;
  }

  async touchSession(tx: Tx, sessionId: string): Promise<void> {
    await tx.userSession.updateMany({
      where: { id: sessionId },
      data: { lastUsedAt: new Date() },
    });
  }

  async findUserById(tx: Tx, userId: string): Promise<UserForPasswordChange | null> {
    const user = await tx.user.findFirst({
      where: { id: userId, deletedAt: null, active: true },
      select: {
        id: true,
        name: true,
        passwordHash: true,
        email: true,
        emailVerifiedAt: true,
        // El nombre del local va en el aviso de cambio de clave. Viene en la
        // misma consulta: es un join sobre la clave primaria de tenants.
        tenant: { select: { name: true } },
      },
    });

    if (user === null) return null;

    return {
      id: user.id,
      name: user.name,
      passwordHash: user.passwordHash,
      email: user.email,
      emailVerified: user.emailVerifiedAt !== null,
      tenantName: user.tenant.name,
    };
  }

  async updatePasswordHash(
    tx: Tx,
    data: { userId: string; passwordHash: string },
  ): Promise<void> {
    await tx.user.updateMany({
      where: { id: data.userId },
      data: { passwordHash: data.passwordHash },
    });
  }

  async setPassword(
    tx: Tx,
    data: { userId: string; passwordHash: string },
  ): Promise<void> {
    await tx.user.updateMany({
      where: { id: data.userId },
      data: {
        passwordHash: data.passwordHash,
        // La clave es definitiva: se termina la obligacion de cambiarla y se
        // saca el vencimiento que tenia la temporal.
        mustChangePassword: false,
        passwordExpiresAt: null,
      },
    });
  }
}
