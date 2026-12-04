import type { Tx } from '../../../shared/db/index.js';
import type { AuditEntry } from '../domain/audit.js';
import type { AuditRepository } from '../domain/audit.repository.js';

/**
 * Implementacion de `AuditRepository` con Prisma Client.
 *
 * Solo inserta. No hay update ni delete a proposito: la tabla es de solo
 * agregar, y no tener el metodo es mas fuerte que acordarse de no llamarlo.
 *
 * `before` y `after` son `jsonb` que admite nulo. Prisma distingue el `null` de
 * SQL del `null` de JSON y para el primero pide su centinela `Prisma.DbNull`,
 * que vive en el cliente generado — fuera del alcance de este modulo, porque el
 * cliente solo se usa dentro de `shared/db`.
 *
 * La salida es mas simple que el centinela: la clave **se omite**. La columna
 * admite nulo y no tiene default, asi que no mandarla deja NULL de SQL, que es
 * justo lo que se quiere — "no habia estado previo" (un alta) no es lo mismo que
 * "el estado previo era el valor JSON null".
 */
export class PrismaAuditRepository implements AuditRepository {
  async append(tx: Tx, tenantId: string, entry: AuditEntry): Promise<string> {
    const row = await tx.auditLogEntry.create({
      data: {
        tenantId,
        userId: entry.userId,
        entity: entry.entity,
        entityId: entry.entityId,
        action: entry.action,
        ...(entry.before === undefined ? {} : { before: entry.before as object }),
        ...(entry.after === undefined ? {} : { after: entry.after as object }),
      },
      select: { id: true },
    });

    return row.id;
  }
}
