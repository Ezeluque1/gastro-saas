import { z } from 'zod';

import { isPermission, type Permission } from '../domain/permissions.js';

/**
 * DTOs y validacion de la entrada de usuarios, roles y permisos.
 *
 * El catalogo de permisos es la fuente de verdad de que codigos se aceptan, y
 * vive en `domain/permissions.js`. Validar contra el catalogo y no contra la
 * base es lo correcto: `role_permissions.permission_code` es texto libre, asi
 * que sin esta validacion se podria guardar un permiso que ningun endpoint
 * exige — una fila que no hace nada y que el Dueno creeria que si.
 */

/**
 * Nombre de un rol.
 *
 * Se recorta antes de medir, para que `"   "` no pase como nombre de tres
 * caracteres. El maximo es el de la columna (`VarChar(60)`): dejarlo mas largo
 * cambiaria un 400 claro por un error de la base.
 */
const roleNameSchema = z.string().trim().min(1).max(60);

/**
 * La `version` que el cliente cargo.
 *
 * Obligatoria en toda modificacion: sin ella no hay control de ediciones
 * simultaneas, y el ultimo en guardar pisaria al anterior sin que nadie se
 * enterara. `coerce` no se usa a proposito — viaja en un cuerpo JSON, donde un
 * numero es un numero.
 */
const versionSchema = z.number().int().min(1);

export const roleIdParamsSchema = z.strictObject({
  slug: z.string(),
  id: z.uuid(),
});

export const createRoleSchema = z.strictObject({
  name: roleNameSchema,
});

export const renameRoleSchema = z.strictObject({
  name: roleNameSchema,
  version: versionSchema,
});

/** Un codigo del catalogo. Cualquier otro texto es un 400. */
const permissionSchema: z.ZodType<Permission> = z.string().refine(isPermission, {
  error: 'Permiso desconocido. Los validos salen de GET /permissions.',
});

export const replacePermissionsSchema = z.strictObject({
  /**
   * El conjunto COMPLETO de permisos del rol, no un delta: el PUT reemplaza.
   *
   * Se admite vacio: un rol sin permisos es util para dejar a alguien sin acceso
   * sin borrarle el usuario ni reasignarlo.
   *
   * Los repetidos se descartan en vez de rechazarse. Es un conjunto, asi que
   * mandar dos veces el mismo permiso no es ambiguo: expresa lo mismo. Y sin
   * esto el `createMany` chocaria contra el indice unico `(role_id,
   * permission_code)` y saldria un 409 que no le dice nada al Dueno.
   */
  permissions: z
    .array(permissionSchema)
    .max(200)
    .transform((codes) => [...new Set(codes)]),
  version: versionSchema,
});

export const deleteRoleQuerySchema = z.strictObject({
  /**
   * La `version` del DELETE viaja en la query y no en el cuerpo.
   *
   * Un DELETE con cuerpo es legal pero incomodo: varios clientes y proxies lo
   * descartan, y `jsonOnly()` le exigiria `Content-Type` a un pedido que no
   * tiene nada que mandar. Por eso llega como texto y hay que convertirla, que
   * es la diferencia con `versionSchema`.
   */
  version: z.coerce.number().int().min(1),
});

export type CreateRoleInput = z.infer<typeof createRoleSchema>;
export type RenameRoleInput = z.infer<typeof renameRoleSchema>;
export type ReplacePermissionsInput = z.infer<typeof replacePermissionsSchema>;

/* -------------------------------------------------------------------------- */
/* Usuarios (fase 2.3)                                                        */
/* -------------------------------------------------------------------------- */

/**
 * El nombre de ingreso.
 *
 * Se normaliza a **minusculas**, y eso importa: el indice unico es
 * `(tenant_id, login)` con comparacion exacta, y el login tambien busca exacto.
 * Sin normalizar, un usuario creado como `Caja1` no podria entrar escribiendo
 * `caja1`, y el local tendria dos cuentas distintas que se leen igual. La misma
 * normalizacion se aplica en `POST /auth/login` (ver `auth.schemas.ts`).
 *
 * Sin espacios ni arroba: un login con espacios se tipea mal en una tablet, y
 * uno con `@` se confunde con el email.
 */
export const loginNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(60)
  .regex(/^[a-z0-9._-]+$/, {
    error: 'Solo letras sin acento, numeros, punto, guion y guion bajo.',
  });

const personNameSchema = z.string().trim().min(1).max(120);

/**
 * El email, opcional.
 *
 * A minusculas porque el indice unico esta sobre `lower(email)`. `null` explicito
 * para poder BORRARLO en el PATCH: omitir el campo y mandarlo en null son cosas
 * distintas, y sin el null no habria forma de quitar un email mal cargado.
 */
const optionalEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(180)
  .pipe(z.email())
  .nullable();

/** Una asignacion de rol. `branchId` nulo es "todas las sucursales". */
const branchRoleSchema = z.strictObject({
  branchId: z.uuid().nullable(),
  roleId: z.uuid(),
});

/**
 * El conjunto de asignaciones.
 *
 * Al menos una: un usuario sin rol no puede hacer nada y ni siquiera ve su
 * propio local, asi que es un estado que no vale la pena poder crear. Para
 * sacarle el acceso a alguien estan la baja y el rol sin permisos.
 *
 * Los repetidos se descartan: el indice unico de la base los rechazaria con un
 * 409 que no explica nada, y mandar dos veces la misma asignacion expresa lo
 * mismo que mandarla una.
 */
const branchRolesSchema = z
  .array(branchRoleSchema)
  .min(1)
  .max(50)
  .transform((items) => {
    const vistos = new Set<string>();

    return items.filter((item) => {
      const clave = `${item.branchId ?? 'todas'}:${item.roleId}`;
      if (vistos.has(clave)) return false;
      vistos.add(clave);
      return true;
    });
  });

export const userIdParamsSchema = z.strictObject({
  slug: z.string(),
  id: z.uuid(),
});

export const listUsersQuerySchema = z.strictObject({
  roleId: z.uuid().optional(),
  branchId: z.uuid().optional(),
  /** Llega como texto en la query: `?active=false`. */
  active: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  q: z.string().trim().min(1).max(60).optional(),
});

export const createUserSchema = z.strictObject({
  login: loginNameSchema,
  name: personNameSchema,
  /**
   * Opcional. Que NO se verifica: lo escribio el Dueno y nadie comprobo que
   * exista ni que sea de esta persona, asi que la recuperacion por codigo —que
   * exige email verificado— no va a funcionar con el.
   */
  email: optionalEmailSchema.optional(),
  branchRoles: branchRolesSchema,
});

export const updateUserSchema = z.strictObject({
  name: personNameSchema,
  email: optionalEmailSchema,
  version: versionSchema,
});

export const replaceBranchRolesSchema = z.strictObject({
  branchRoles: branchRolesSchema,
  version: versionSchema,
});

export const deleteUserQuerySchema = z.strictObject({
  version: z.coerce.number().int().min(1),
});

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type ReplaceBranchRolesInput = z.infer<typeof replaceBranchRolesSchema>;

/**
 * El cuerpo de la reactivacion: solo la `version`.
 *
 * Va en el cuerpo y no en la query, al contrario del DELETE: este es un POST,
 * que ya manda cuerpo JSON, asi que no hay motivo para sacarla de ahi.
 */
export const reactivateUserSchema = z.strictObject({
  version: versionSchema,
});
