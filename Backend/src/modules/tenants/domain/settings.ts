/**
 * Configuracion del local.
 *
 * **Que esta definido y que no.** El documento lista las categorias —moneda,
 * redondeo, envio fijo, tiempos de preparacion, alertas de stock, impresion y
 * comportamiento del bot— pero no los nombres de los campos. Esta fase define
 * solo tres del jsonb: moneda, redondeo del total y envio fijo. Son los que el
 * MVP necesita ya.
 *
 * Los demas entran en SU fase, porque ahi se sabe que forma necesitan: los
 * tiempos de preparacion con el catalogo, las alertas con el stock, la
 * impresion con los pedidos y el bot con WhatsApp. Definirlos ahora seria
 * inventar nombres que esas fases probablemente contradigan.
 *
 * El esquema es **estricto**: un campo que no este declarado da 400. Es lo que
 * evita que un typo se guarde en silencio en un jsonb y despues nadie entienda
 * por que una preferencia no tiene efecto.
 *
 * docs/Backend: "Endpoints por modulo" (Local, ajustes...) y "Convenciones de
 * la API" (Importes).
 */

/** Como se redondea el TOTAL del pedido, en pesos. */
export const ROUNDING_STEPS = [0, 1, 10, 100] as const;

export type RoundingStep = (typeof ROUNDING_STEPS)[number];

/**
 * Redondeo por defecto: **ninguno**.
 *
 * Misma razon que los topes en pesos: con la inflacion, cualquier paso que se
 * eligiera hoy queda viejo, y uno inventado cambiaria los totales de un local
 * sin que nadie lo haya decidido. `0` es explicito — no redondear.
 */
export const DEFAULT_ROUNDING: RoundingStep = 0;

export const DEFAULT_CURRENCY = 'ARS';

/** Un importe en pesos, como string decimal con dos decimales. */
export type Amount = string;

/**
 * Normaliza un importe a dos decimales.
 *
 * Hace falta SOLO para los importes del jsonb. Los que son columna `Decimal` los
 * normaliza la base sola, y esa asimetria fue un bug: `fixedDeliveryAmount`
 * entraba como `"1500"` y salia como `"1500"`, mientras los otros salian
 * `"1500.00"`. El contrato promete dos decimales para todo monto, asi que un
 * frontend que parsea las dos formas distinto se rompe con uno y no con los
 * otros — el peor tipo de inconsistencia.
 *
 * Se aplica al LEER y no solo al escribir, para que las filas que ya estan
 * guardadas con otro formato salgan bien igual.
 */
export function normalizeAmount(value: string): Amount {
  const numero = Number(value);

  return Number.isFinite(numero)
    ? numero.toFixed(2)
    : DEFAULT_PREFERENCES.fixedDeliveryAmount;
}

/** Los tres campos del jsonb que esta fase define. */
export interface TenantPreferences {
  /** Codigo ISO 4217. Hoy siempre `ARS`; el campo existe para no migrar despues. */
  readonly currency: string;
  /**
   * A cuanto se redondea el total: 0, 1, 10 o 100 pesos.
   *
   * Es el "redondeo del local al total" del documento. El redondeo por linea
   * (mitad hacia arriba a dos decimales) es del backend y NO se configura.
   */
  readonly roundTotalTo: RoundingStep;
  /** Monto fijo de envio. `"0.00"` significa sin cargo o sin configurar. */
  readonly fixedDeliveryAmount: Amount;
}

export const DEFAULT_PREFERENCES: TenantPreferences = {
  currency: DEFAULT_CURRENCY,
  roundTotalTo: DEFAULT_ROUNDING,
  fixedDeliveryAmount: '0.00',
};

/**
 * Lee las preferencias del jsonb quedandose SOLO con lo declarado.
 *
 * Es una lista blanca, y eso implementa literalmente el "No incluye
 * credenciales" de la tabla de endpoints: si manana alguien guarda un token en
 * el jsonb, no sale por la API. Lo que falta toma su valor por defecto, asi que
 * un local viejo sin estos campos responde igual que uno nuevo.
 */
export function readPreferences(value: unknown): TenantPreferences {
  if (typeof value !== 'object' || value === null) return DEFAULT_PREFERENCES;

  const raw = value as Record<string, unknown>;

  return {
    currency: typeof raw['currency'] === 'string' ? raw['currency'] : DEFAULT_CURRENCY,
    roundTotalTo: isRoundingStep(raw['roundTotalTo'])
      ? raw['roundTotalTo']
      : DEFAULT_ROUNDING,
    fixedDeliveryAmount:
      typeof raw['fixedDeliveryAmount'] === 'string'
        ? normalizeAmount(raw['fixedDeliveryAmount'])
        : DEFAULT_PREFERENCES.fixedDeliveryAmount,
  };
}

function isRoundingStep(value: unknown): value is RoundingStep {
  return (
    typeof value === 'number' && (ROUNDING_STEPS as readonly number[]).includes(value)
  );
}
