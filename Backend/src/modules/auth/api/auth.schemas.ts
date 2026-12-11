import { z } from 'zod';

import { MIN_PASSWORD_LENGTH, checkPassword } from '../../../shared/crypto/index.js';

/**
 * DTOs y validacion de la entrada de autenticacion.
 *
 * La REGLA de que es una clave aceptable vive en `shared/crypto`, porque la
 * comparten el alta, el cambio de clave y la recuperacion. Aca solo se la
 * aplica y se arma el mensaje.
 */

const MENSAJES: Record<string, string> = {
  too_short: `La clave necesita al menos ${String(MIN_PASSWORD_LENGTH)} caracteres.`,
  too_common: 'Esa clave es demasiado comun. Elegi otra.',
  only_whitespace: 'La clave no puede ser solo espacios.',
};

export const passwordSchema = z.string().superRefine((value, ctx) => {
  const problema = checkPassword(value);
  if (problema === null) return;

  ctx.addIssue({ code: 'custom', message: MENSAJES[problema] ?? 'Clave invalida.' });
});

export const activateSchema = z.strictObject({
  token: z.string().min(1).max(200),
  password: passwordSchema,
});

export const loginSchema = z.strictObject({
  // A minusculas, igual que al crear el usuario (`users/api/users.schemas.ts`).
  // El indice unico es `(tenant_id, login)` con comparacion exacta, asi que sin
  // esto una cuenta creada como `caja1` no entraria escribiendo `Caja1` — y en
  // una tablet la primera letra sale en mayuscula sola.
  login: z.string().trim().toLowerCase().min(1).max(60),
  // En el login NO se valida la politica de clave: hacerlo rechazaria con un
  // error distinto una clave corta, y eso delata que la cuenta existe o no.
  // Toda clave incorrecta tiene que dar el mismo 401.
  password: z.string().min(1).max(200),
});

export const changePasswordSchema = z.strictObject({
  // A la clave ACTUAL no se le aplica la politica: si la cuenta tiene una clave
  // vieja que hoy no pasaria la validacion, el usuario tiene que poder cambiarla
  // igual. Validarla aca lo dejaria trabado sin salida.
  currentPassword: z.string().min(1).max(200),
  newPassword: passwordSchema,
});

/**
 * El email del pedido de recuperacion.
 *
 * Se normaliza a minusculas: el indice unico de la base esta sobre
 * `lower(email)`, asi que `Ana@` y `ana@` son la misma cuenta y tienen que
 * compartir tambien el contador del limite de pedidos.
 */
const resetEmailSchema = z.string().trim().toLowerCase().max(180).pipe(z.email());

export const passwordResetRequestSchema = z.strictObject({
  email: resetEmailSchema,
});

export const passwordResetConfirmSchema = z.strictObject({
  email: resetEmailSchema,
  // Exactamente seis digitos. Validar la FORMA no filtra nada (el largo del
  // codigo es publico) y evita gastar un argon2 por cada basura que llegue.
  code: z.string().regex(/^\d{6}$/, 'El codigo son seis digitos.'),
  newPassword: passwordSchema,
});

/**
 * El id de la sesion que se quiere cerrar.
 *
 * Se valida la forma de UUID en la ruta: un id con otra forma se rechaza con un
 * 400 antes de llegar a la base, en vez de que Postgres falle al castear.
 */
export const sessionIdParamsSchema = z.strictObject({
  slug: z.string(),
  id: z.uuid(),
});

export type ActivateInput = z.infer<typeof activateSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type PasswordResetRequestInput = z.infer<typeof passwordResetRequestSchema>;
export type PasswordResetConfirmInput = z.infer<typeof passwordResetConfirmSchema>;
