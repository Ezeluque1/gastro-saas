import { Router } from 'express';

import {
  authenticatedRoute,
  csrfGuard,
  permissionRoute,
  tenantFromSlug,
  tenantWriteGuard,
  tenantWide,
  validate,
  type PermissionHandler,
  type PermissionPolicy,
} from '../../../shared/http/index.js';

import type { EffectivePermissions, Permission } from '../../users/index.js';

import type { BranchesController } from './branches.controller.js';
import type { PaymentMethodsController } from './payment-methods.controller.js';
import type { SettingsController } from './settings.controller.js';
import {
  branchIdParamsSchema,
  createBranchSchema,
  deleteBranchQuerySchema,
  updateBranchSchema,
  updateSettingsSchema,
  createPaymentMethodSchema,
  paymentMethodIdParamsSchema,
  renamePaymentMethodSchema,
} from './tenants.schemas.js';

/**
 * Rutas del local: el propio local, sus sucursales, sus ajustes y sus medios de
 * pago. Bajo `/l/:slug/api/v1`.
 *
 * **Por que la politica de permisos llega desde afuera.** Este modulo no puede
 * importar a `users` —de donde saldria la politica— porque `users` ya lo importa
 * a el para resolver el slug, y seria un ciclo. Tampoco a `auth`, que tambien lo
 * importa. Asi que `src/app.ts`, que conoce a los tres, arma la politica una vez
 * y la reparte. Es el mismo arreglo que ya usa `createUsersRouter`.
 *
 * Los permisos que exige cada ruta salen de la tabla de endpoints del documento:
 * leer es "Sesion" (cualquier usuario autenticado) y escribir es
 * `settings.manage`.
 *
 * docs/Backend: "Endpoints por modulo" (Local, ajustes, sucursales y medios de
 * pago).
 */

export interface TenantsRouterDeps {
  readonly resolveTenant: (
    slug: string,
  ) => Promise<{ id: string; status: string } | null>;
  readonly policy: PermissionPolicy<EffectivePermissions, Permission>;
}

export function tenantsRouter(
  branches: BranchesController,
  settings: SettingsController,
  paymentMethods: PaymentMethodsController,
  deps: TenantsRouterDeps,
): Router {
  const router = Router();
  const local = Router({ mergeParams: true });

  local.use(csrfGuard());

  // Escrituras de negocio: con el local suspendido se frenan todas.
  local.use(tenantWriteGuard());

  // El permiso va tipado contra el catalogo, asi que una ruta que pida uno
  // inexistente no compila.
  const conPermiso = (
    permission: Permission,
    handler: PermissionHandler<EffectivePermissions>,
  ) => permissionRoute(deps.policy, permission, tenantWide, handler);

  /**
   * Las lecturas piden "Sesion" y no un permiso del catalogo, tal como las
   * declara la tabla de endpoints: sin el local, sus sucursales y sus ajustes el
   * frontend no puede ni dibujar la pantalla.
   *
   * `authenticatedRoute` igual carga los permisos —el handler los usa para
   * recortar las sucursales al alcance del usuario— y igual aplica la regla del
   * local suspendido.
   */
  const conSesion = (handler: PermissionHandler<EffectivePermissions>) =>
    authenticatedRoute(deps.policy, handler);

  local.get('/tenant', conSesion(branches.tenant));

  local.get('/settings', conSesion(settings.get));

  local.patch(
    '/settings',
    validate({ body: updateSettingsSchema }),
    conPermiso('settings.manage', settings.update),
  );

  local.get('/branches', conSesion(branches.list));

  local.post(
    '/branches',
    validate({ body: createBranchSchema }),
    conPermiso('settings.manage', branches.create),
  );

  local.get(
    '/branches/:id',
    validate({ params: branchIdParamsSchema }),
    conSesion(branches.get),
  );

  local.patch(
    '/branches/:id',
    validate({ params: branchIdParamsSchema, body: updateBranchSchema }),
    conPermiso('settings.manage', branches.update),
  );

  local.delete(
    '/branches/:id',
    validate({ params: branchIdParamsSchema, query: deleteBranchQuerySchema }),
    conPermiso('settings.manage', branches.deactivate),
  );

  local.get('/payment-methods', conSesion(paymentMethods.list));

  local.post(
    '/payment-methods',
    validate({ body: createPaymentMethodSchema }),
    conPermiso('settings.manage', paymentMethods.create),
  );

  local.patch(
    '/payment-methods/:id',
    validate({
      params: paymentMethodIdParamsSchema,
      body: renamePaymentMethodSchema,
    }),
    conPermiso('settings.manage', paymentMethods.rename),
  );

  local.delete(
    '/payment-methods/:id',
    validate({ params: paymentMethodIdParamsSchema }),
    conPermiso('settings.manage', paymentMethods.deactivate),
  );

  router.use('/l/:slug/api/v1', tenantFromSlug(deps.resolveTenant), local);

  return router;
}
