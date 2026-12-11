import type { Tx } from '../../../shared/db/index.js';
import type {
  SettingsInput,
  SettingsRepository,
  SettingsView,
} from '../domain/settings.repository.js';
import { readPreferences } from '../domain/settings.js';

/**
 * Implementacion de `SettingsRepository` con Prisma Client.
 *
 * RLS deja visible exactamente una fila, la del local de la sesion, asi que
 * ninguna consulta filtra por `tenant_id`.
 */

/**
 * Un `Decimal` de Prisma a string con dos decimales.
 *
 * `toFixed(2)` y no `toString()`: la base guarda `numeric(14,2)`, pero
 * `toString()` puede devolver `"0"` o `"10"` segun el valor, y el contrato dice
 * dos decimales siempre. Un frontend que parsea `"10"` y `"10.00"` distinto es
 * un bug que aparece una vez cada tanto.
 */
function toAmount(value: { toFixed: (digits: number) => string }): string {
  return value.toFixed(2);
}

export class PrismaSettingsRepository implements SettingsRepository {
  async load(tx: Tx): Promise<SettingsView> {
    const row = await tx.tenantSettings.findFirstOrThrow({
      select: {
        timezone: true,
        businessDayCutoff: true,
        discountLimitPercent: true,
        egressLimitAmount: true,
        egressShiftLimitAmount: true,
        pendingPaymentOnDeliver: true,
        blockOnInsufficientStock: true,
        blockCloseWithPending: true,
        settings: true,
        version: true,
      },
    });

    const prefs = readPreferences(row.settings);

    return {
      timezone: row.timezone,
      businessDayCutoff: row.businessDayCutoff,
      discountLimitPercent: toAmount(row.discountLimitPercent),
      egressLimitAmount: toAmount(row.egressLimitAmount),
      egressShiftLimitAmount: toAmount(row.egressShiftLimitAmount),
      pendingPaymentOnDeliver: row.pendingPaymentOnDeliver,
      blockOnInsufficientStock: row.blockOnInsufficientStock,
      blockCloseWithPending: row.blockCloseWithPending,
      currency: prefs.currency,
      roundTotalTo: prefs.roundTotalTo,
      fixedDeliveryAmount: prefs.fixedDeliveryAmount,
      version: row.version,
    };
  }

  async update(
    tx: Tx,
    data: SettingsInput & { version: number },
  ): Promise<{ version: number } | null> {
    const { count } = await tx.tenantSettings.updateMany({
      where: { version: data.version },
      data: {
        timezone: data.timezone,
        businessDayCutoff: data.businessDayCutoff,
        discountLimitPercent: data.discountLimitPercent,
        egressLimitAmount: data.egressLimitAmount,
        egressShiftLimitAmount: data.egressShiftLimitAmount,
        pendingPaymentOnDeliver: data.pendingPaymentOnDeliver,
        blockOnInsufficientStock: data.blockOnInsufficientStock,
        blockCloseWithPending: data.blockCloseWithPending,
        // El jsonb se REEMPLAZA con los tres campos declarados. Si manana una
        // fase agrega mas, los suma aca; mientras tanto, guardar solo lo
        // declarado evita arrastrar basura que nadie lee.
        settings: {
          currency: data.currency,
          roundTotalTo: data.roundTotalTo,
          fixedDeliveryAmount: data.fixedDeliveryAmount,
        },
        version: { increment: 1 },
      },
    });

    return count === 0 ? null : { version: data.version + 1 };
  }
}
