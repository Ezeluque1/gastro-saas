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
