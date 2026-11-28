import type { SessionRepository } from '../domain/session.repository.js';

/**
 * Implementacion de `SessionRepository` con Prisma Client.
 *
 * Todas las consultas corren dentro de la transaccion recibida, que ya tiene
 * `app.tenant_id` fijado. Eso tiene una consecuencia importante y deliberada:
 * buscar una sesion por su hash SOLO encuentra las del local de la URL. Un
 * token valido de otro local no aparece, y el login responde 401 igual que con
 * un token inventado — sin forma de averiguar que el token sirve en otro lado.
 */
export const prismaSessionRepository: SessionRepository = {
  async findUserByLogin(tx, login) {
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
  },

  async findUserByActivationTokenHash(tx, tokenHash) {
    const user = await tx.user.findFirst({
      where: { activationTokenHash: tokenHash, deletedAt: null, active: true },
      select: { id: true, activationExpiresAt: true },
    });

    return user;
  },

  async activateUser(tx, data) {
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
  },

  async createSession(tx, data) {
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
  },

  async findSessionByTokenHash(tx, tokenHash) {
    return tx.userSession.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        tenantId: true,
        userId: true,
        expiresAt: true,
        revokedAt: true,
      },
    });
  },

  async revokeSession(tx, sessionId) {
    // updateMany y no update: si la sesion no existe o es de otro local, esto
    // afecta 0 filas en vez de lanzar. Cerrar sesion nunca deberia fallar.
    await tx.userSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  },

  async revokeAllSessionsOf(tx, userId) {
    const { count } = await tx.userSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    return count;
  },

  async touchSession(tx, sessionId) {
    await tx.userSession.updateMany({
      where: { id: sessionId },
      data: { lastUsedAt: new Date() },
    });
  },

  async updatePasswordHash(tx, data) {
    await tx.user.updateMany({
      where: { id: data.userId },
      data: { passwordHash: data.passwordHash },
    });
  },
};
