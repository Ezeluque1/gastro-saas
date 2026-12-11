import type { Tx } from '../../../shared/db/index.js';
import type {
  PaymentMethodRepository,
  PaymentMethodType,
  PaymentMethodView,
} from '../domain/payment-method.repository.js';

/**
 * Implementacion de `PaymentMethodRepository` con Prisma Client.
 *
 * RLS limita todo al local de la sesion.
 */
export class PrismaPaymentMethodRepository implements PaymentMethodRepository {
  async list(tx: Tx): Promise<readonly PaymentMethodView[]> {
    return tx.paymentMethod.findMany({
      // Los activos primero: es el orden en que se eligen al cobrar.
      orderBy: [{ active: 'desc' }, { name: 'asc' }],
      select: { id: true, name: true, type: true, active: true },
    });
  }

  async findById(tx: Tx, id: string): Promise<PaymentMethodView | null> {
    return tx.paymentMethod.findFirst({
      where: { id },
      select: { id: true, name: true, type: true, active: true },
    });
  }

  async create(
    tx: Tx,
    data: { tenantId: string; name: string; type: PaymentMethodType },
  ): Promise<string> {
    const row = await tx.paymentMethod.create({
      data: { tenantId: data.tenantId, name: data.name, type: data.type },
      select: { id: true },
    });

    return row.id;
  }

  async update(tx: Tx, data: { id: string; name: string }): Promise<void> {
    // Solo el nombre. El TIPO no se edita: decide si el medio suma al efectivo
    // esperado en caja, y cambiarlo despues de que hubo pagos dejaria las
    // rendiciones viejas sin explicacion. Para cambiar de tipo se da de baja y
    // se crea otro.
    await tx.paymentMethod.updateMany({
      where: { id: data.id },
      data: { name: data.name },
    });
  }

  async deactivate(tx: Tx, id: string): Promise<void> {
    await tx.paymentMethod.updateMany({ where: { id }, data: { active: false } });
  }

  async countOtherActive(tx: Tx, exceptId: string): Promise<number> {
    return tx.paymentMethod.count({ where: { id: { not: exceptId }, active: true } });
  }
}
