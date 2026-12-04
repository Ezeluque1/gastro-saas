import { Router } from 'express';

import {
  csrfGuard,
  permissionRoute,
  tenantFromSlug,
  tenantWide,
  type PermissionPolicy,
} from '../../../shared/http/index.js';
import type { EffectivePermissions } from '../domain/effective-permissions.js';
import type { Permission } from '../domain/permissions.js';

import type { UsersController } from './users.controller.js';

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

export function usersRouter(controller: UsersController, deps: UsersRouterDeps): Router {
  const router = Router();
  const local = Router({ mergeParams: true });

  local.use(csrfGuard());

  // Alcance total: administrar roles es del local, no de una sucursal.
  local.get(
    '/permissions',
    permissionRoute(deps.policy, 'roles.manage', tenantWide, controller.listPermissions),
  );

  router.use('/l/:slug/api/v1', tenantFromSlug(deps.resolveTenant), local);

  return router;
}
