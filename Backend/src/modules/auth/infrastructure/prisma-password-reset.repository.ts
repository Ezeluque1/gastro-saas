import type { Tx } from '../../../shared/db/index.js';
import type {
  OwnerForReset,
  PasswordResetRepository,
  StoredResetCode,
} from '../domain/password-reset.repository.js';

/**
 * Implementacion de `PasswordResetRepository` con Prisma Client.
 *
 * Todas las consultas corren dentro de la transaccion recibida, que ya tiene
 * `app.tenant_id` fijado: buscar por email solo encuentra usuarios del local de
 * la URL, asi que el mismo email en dos locales no se mezcla.
 *
 * Los parametros van anotados a mano: una clase con `implements` no recibe el
 * tipado contextual del puerto, y sin las anotaciones quedarian en `any`.
 */
export class PrismaPasswordResetRepository implements PasswordResetRepository {
  async findOwnerByEmail(tx: Tx, email: string): Promise<OwnerForReset | null> {
    const user = await tx.user.findFirst({
      where: {
        // Insensible a mayusculas, como el indice unico sobre lower(email).
        email: { equals: email, mode: 'insensitive' },
        deletedAt: null,
        active: true,
        // El documento limita la recuperacion por email a los Duenos con email
        // verificado. Cualquier otro rol lo restablece una persona.
        emailVerifiedAt: { not: null },
        branchRoles: { some: { role: { templateKey: 'owner' } } },
      },
      select: {
        id: true,
        name: true,
        email: true,
        tenant: { select: { name: true } },
      },
    });

    // El filtro ya exige email no nulo por el indice, pero el tipo no lo sabe.
    if (user?.email == null) return null;

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      tenantName: user.tenant.name,
    };
  }

  async issueCode(
    tx: Tx,
    data: { tenantId: string; userId: string; codeHash: string; expiresAt: Date },
  ): Promise<string> {
    // Un codigo activo por vez: los anteriores quedan marcados como usados en
    // la misma transaccion que emite el nuevo.
    await tx.passwordResetCode.updateMany({
      where: { userId: data.userId, usedAt: null },
      data: { usedAt: new Date() },
    });

    const code = await tx.passwordResetCode.create({
      data: {
        tenantId: data.tenantId,
        userId: data.userId,
        codeHash: data.codeHash,
        expiresAt: data.expiresAt,
      },
      select: { id: true },
    });

    return code.id;
  }

  async findLatestCode(tx: Tx, userId: string): Promise<StoredResetCode | null> {
    return tx.passwordResetCode.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        codeHash: true,
        expiresAt: true,
        usedAt: true,
        attempts: true,
      },
    });
  }

  async countFailedAttempt(tx: Tx, codeId: string): Promise<void> {
    await tx.passwordResetCode.updateMany({
      where: { id: codeId },
      data: { attempts: { increment: 1 } },
    });
  }

  async markUsed(tx: Tx, codeId: string): Promise<number> {
    // Condicionado a que siga sin usar: si dos canjes llegan con el mismo
    // codigo, el segundo afecta 0 filas. Es lo que convierte "un solo uso" en
    // una garantia y no en una intencion.
    const { count } = await tx.passwordResetCode.updateMany({
      where: { id: codeId, usedAt: null },
      data: { usedAt: new Date() },
    });

    return count;
  }
}
