import { Router } from 'express';

import {
  csrfGuard,
  permissionRoute,
  tenantFromSlug,
  tenantWriteGuard,
  tenantWide,
  validate,
  type PermissionHandler,
  type PermissionPolicy,
} from '../../../shared/http/index.js';
import type { EffectivePermissions } from '../domain/effective-permissions.js';
import type { Permission } from '../domain/permissions.js';

import type { RolesController } from './roles.controller.js';
import type { UsersController } from './users.controller.js';
import {
  createRoleSchema,
  deleteRoleQuerySchema,
  renameRoleSchema,
  replacePermissionsSchema,
  roleIdParamsSchema,
} from './users.schemas.js';

/**
 * Rutas de usuarios, roles y permisos, bajo `/l/:slug/api/v1`.
 *
 * Solo define rutas y declara el permiso que cada una exige. Nada de logica:
 * eso es del controller y del service.
 *
 * El permiso se declara aca, al lado de la ruta, porque es parte del contrato
 * del endpoint: leerlo no deberia obligar a abrir el controller.
 *
 * docs/Backend: "Endpoints por modulo" (Usuarios y roles).
 */

export interface UsersRouterDeps {
  readonly resolveTenant: (
    slug: string,
  ) => Promise<{ id: string; status: string } | null>;
  /**
   * La politica de permisos, ya armada: la sesion la valida `auth` y los
   * permisos los carga este modulo. Se recibe desde afuera para que `users` no
   * importe a `auth`, que ya lo importa a el.
   */
  readonly policy: PermissionPolicy<EffectivePermissions, Permission>;
}

type PermissionHandlerOf = PermissionHandler<EffectivePermissions>;

export function usersRouter(
  controller: UsersController,
  roles: RolesController,
  deps: UsersRouterDeps,
): Router {
  const router = Router();
  const local = Router({ mergeParams: true });

  local.use(csrfGuard());

  // Primer modulo con escrituras de NEGOCIO, asi que es el primero que monta el
  // guard de local suspendido. La fase 1.4 lo dejo anotado: hasta ahora solo lo
  // usaba `POST /auth/activate`, porque el resto de `auth` esta exento.
  //
  // Son dos reglas distintas y las dos hacen falta: este guard frena las
  // escrituras de TODOS por metodo HTTP, y `permissionRoute` limita las lecturas
  // al Dueno y al Encargado por rol.
  local.use(tenantWriteGuard());

  // Todo lo de este modulo exige alcance total: administrar roles, usuarios y
  // configuracion es del local y no de una sucursal.
  const conPermiso = (permission: Permission, handler: PermissionHandlerOf) =>
    permissionRoute(deps.policy, permission, tenantWide, handler);

  local.get('/permissions', conPermiso('roles.manage', controller.listPermissions));

  local.get('/roles', conPermiso('roles.manage', roles.list));

  local.post(
    '/roles',
    validate({ body: createRoleSchema }),
    conPermiso('roles.manage', roles.create),
  );

  local.get(
    '/roles/:id',
    validate({ params: roleIdParamsSchema }),
    conPermiso('roles.manage', roles.get),
  );

  local.patch(
    '/roles/:id',
    validate({ params: roleIdParamsSchema, body: renameRoleSchema }),
    conPermiso('roles.manage', roles.rename),
  );

  local.put(
    '/roles/:id/permissions',
    validate({ params: roleIdParamsSchema, body: replacePermissionsSchema }),
    conPermiso('roles.manage', roles.replacePermissions),
  );

  local.delete(
    '/roles/:id',
    validate({ params: roleIdParamsSchema, query: deleteRoleQuerySchema }),
    conPermiso('roles.manage', roles.remove),
  );

  router.use('/l/:slug/api/v1', tenantFromSlug(deps.resolveTenant), local);

  return router;
}
