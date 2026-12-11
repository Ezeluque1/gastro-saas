import { z } from 'zod';

import {
  DEFAULT_BUSINESS_DAY_CUTOFF,
  DEFAULT_TIMEZONE,
  checkSlug,
} from '../domain/tenant.js';

/**
 * DTOs y validacion de entrada del modulo.
 *
 * La capa de entrada traduce y valida; la REGLA de que forma tiene un slug vive
 * en `domain/`, porque define la URL y el path de la cookie del local. Aca solo
 * se la aplica y se arma el mensaje de error.
 */

const MENSAJES: Record<string, string> = {
  too_short: 'El slug necesita al menos 2 caracteres.',
  too_long: 'El slug no puede pasar de 63 caracteres.',
  bad_format:
    'El slug admite minusculas, numeros y guiones, y no puede empezar ni terminar con guion.',
  reserved: 'Ese slug esta reservado por el sistema.',
};

export const slugSchema = z.string().superRefine((value, ctx) => {
  const problema = checkSlug(value);
  if (problema === null) return;

  ctx.addIssue({
    code: 'custom',
    message: MENSAJES[problema] ?? 'Slug invalido.',
  });
});

/** Datos para dar de alta un local. */
export const createTenantSchema = z.strictObject({
  name: z.string().min(2).max(120),
  slug: slugSchema,

  /** Nombre de la primera sucursal. */
  branchName: z.string().min(2).max(120).default('Casa central'),

  ownerName: z.string().min(2).max(120),
  /**
   * El Dueno necesita email: es lo que le permite recuperar su clave solo, sin
   * depender del administrador de plataforma.
   */
  ownerEmail: z.email().max(180),
  /** Con que entra. Unico dentro del local, no en toda la plataforma. */
  ownerLogin: z.string().min(2).max(60).default('dueno'),

  /**
   * Los dos topes en pesos del Recepcionista.
   *
   * Se piden en el alta y NO tienen valor por defecto. Si no se cargan quedan
   * en 0, y 0 significa que todo egreso requiere aprobacion.
   */
  egressLimitAmount: z.coerce.number().min(0).default(0),
  egressShiftLimitAmount: z.coerce.number().min(0).default(0),

  timezone: z.string().min(3).max(64).default(DEFAULT_TIMEZONE),
  businessDayCutoff: z
    .string()
    .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'El corte del dia va como HH:MM.')
    .default(DEFAULT_BUSINESS_DAY_CUTOFF),
});

export type CreateTenantInput = z.infer<typeof createTenantSchema>;

/* -------------------------------------------------------------------------- */
/* Sucursales (fase 2.4)                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Un tramo de horario.
 *
 * El formato se valida aca; que los tramos no se solapen lo valida
 * `domain/schedule.ts`, porque esa regla no se expresa bien con un esquema.
 */
const timeRangeSchema = z.strictObject({
  from: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, { error: 'Formato HH:MM.' }),
  to: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, { error: 'Formato HH:MM.' }),
});

/**
 * Los horarios de la semana.
 *
 * Todos los dias son opcionales: el que falta esta cerrado. Las claves son las
 * tres primeras letras en ingles, que es lo que ya guarda la base.
 */
const scheduleSchema = z.strictObject({
  mon: z.array(timeRangeSchema).optional(),
  tue: z.array(timeRangeSchema).optional(),
  wed: z.array(timeRangeSchema).optional(),
  thu: z.array(timeRangeSchema).optional(),
  fri: z.array(timeRangeSchema).optional(),
  sat: z.array(timeRangeSchema).optional(),
  sun: z.array(timeRangeSchema).optional(),
});

const branchNameSchema = z.string().trim().min(1).max(120);
const addressSchema = z.string().trim().max(250).nullable();
const phoneSchema = z.string().trim().max(40).nullable();

/** La `version` que el cliente cargo. Obligatoria en toda modificacion. */
const branchVersionSchema = z.number().int().min(1);

export const branchIdParamsSchema = z.strictObject({
  slug: z.string(),
  id: z.uuid(),
});

export const createBranchSchema = z.strictObject({
  name: branchNameSchema,
  address: addressSchema.optional(),
  phone: phoneSchema.optional(),
  /** Si no viene, la sucursal nace sin horarios cargados. */
  schedule: scheduleSchema.optional(),
});

export const updateBranchSchema = z.strictObject({
  name: branchNameSchema,
  address: addressSchema,
  phone: phoneSchema,
  schedule: scheduleSchema,
  version: branchVersionSchema,
});

export const deleteBranchQuerySchema = z.strictObject({
  version: z.coerce.number().int().min(1),
});

export type CreateBranchInput = z.infer<typeof createBranchSchema>;
export type UpdateBranchInput = z.infer<typeof updateBranchSchema>;

/* -------------------------------------------------------------------------- */
/* Ajustes del local (fase 2.4)                                               */
/* -------------------------------------------------------------------------- */

/**
 * Un importe en pesos, como string decimal.
 *
 * String y no `number`: es la convencion de la API para todo monto, y evita que
 * un `Decimal` de la base pase por un float del que vuelve con errores de
 * redondeo. Se aceptan uno o dos decimales, o ninguno, y la base normaliza a
 * dos.
 */
const amountSchema = z
  .string()
  .trim()
  .regex(/^\d{1,12}(\.\d{1,2})?$/, { error: 'Importe como "1250.50", sin signo.' });

/** Un porcentaje de 0 a 100, tambien como string decimal. */
const percentSchema = z
  .string()
  .trim()
  .regex(/^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/, {
    error: 'Porcentaje de 0 a 100, como "10" o "10.50".',
  });

/**
 * Zona horaria IANA.
 *
 * Se valida contra el runtime y no contra una lista propia: `Intl` ya sabe que
 * zonas existen, y una lista a mano quedaria vieja sola.
 */
const timezoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(
    (value) => {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: value });
        return true;
      } catch {
        return false;
      }
    },
    { error: 'Zona horaria IANA desconocida, por ejemplo America/Argentina/Cordoba.' },
  );

const settingsVersionSchema = z.number().int().min(1);

export const updateSettingsSchema = z.strictObject({
  timezone: timezoneSchema,
  /** Hora de inicio del dia comercial. Un pedido a la 01:30 es del dia anterior. */
  businessDayCutoff: z
    .string()
    .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, { error: 'Formato HH:MM.' }),

  discountLimitPercent: percentSchema,
  /**
   * Los dos topes de egreso. `"0"` es un valor legitimo y significa que TODO
   * egreso necesita aprobacion — no "sin tope".
   */
  egressLimitAmount: amountSchema,
  egressShiftLimitAmount: amountSchema,

  pendingPaymentOnDeliver: z.enum(['warn', 'block']),
  blockOnInsufficientStock: z.boolean(),
  blockCloseWithPending: z.boolean(),

  /** ISO 4217. Hoy siempre ARS, pero el campo existe para no migrar despues. */
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, { error: 'Codigo de moneda de tres letras, por ejemplo ARS.' }),
  /** A cuanto se redondea el TOTAL. El redondeo por linea es del backend. */
  roundTotalTo: z.union([z.literal(0), z.literal(1), z.literal(10), z.literal(100)]),
  fixedDeliveryAmount: amountSchema,

  version: settingsVersionSchema,
});

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;

/* -------------------------------------------------------------------------- */
/* Medios de pago (fase 2.4)                                                  */
/* -------------------------------------------------------------------------- */

const paymentMethodNameSchema = z.string().trim().min(1).max(60);

export const paymentMethodIdParamsSchema = z.strictObject({
  slug: z.string(),
  id: z.uuid(),
});

export const createPaymentMethodSchema = z.strictObject({
  name: paymentMethodNameSchema,
  /**
   * Solo `cash` suma al efectivo esperado en caja, y por eso el tipo no se
   * puede editar despues: cambiarlo cuando ya hubo pagos dejaria las
   * rendiciones viejas sin explicacion.
   */
  type: z.enum(['cash', 'card', 'transfer', 'wallet']),
});

/** El PATCH solo cambia el nombre. Ver el comentario del tipo mas arriba. */
export const renamePaymentMethodSchema = z.strictObject({
  name: paymentMethodNameSchema,
});
