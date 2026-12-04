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
