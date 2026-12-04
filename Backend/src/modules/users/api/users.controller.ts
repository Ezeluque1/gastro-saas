import { PERMISSIONS, TENANT_WIDE_PERMISSIONS } from '../domain/permissions.js';
import type { Permission } from '../domain/permissions.js';
import type { EffectivePermissions } from '../domain/effective-permissions.js';
import type { PermissionHandler } from '../../../shared/http/index.js';

/**
 * Handlers HTTP del modulo `users`.
 *
 * Traducen entre HTTP y los casos de uso, y no tienen reglas propias.
 *
 * Los metodos son propiedades con funcion flecha para poder pasarlos al router
 * sin perder el `this`, igual que `AuthController`.
 */

/** Como se expone un permiso del catalogo. */
interface PermissionView {
  readonly code: Permission;
  readonly description: string;
  /**
   * Si el permiso vale para TODO el local y no se puede dar por sucursal.
   *
   * Va en la respuesta porque el editor de roles lo necesita: sin esto el
   * frontend ofreceria asignar `prices.edit` a una sola sucursal, la asignacion
   * se guardaria y despues no concederia nada. Es la clase de regla que hay que
   * mostrar antes, no explicar en un error.
   */
  readonly tenantWide: boolean;
}

export class UsersController {
  /**
   * `GET /permissions` — el catalogo fijo de permisos.
   *
   * Es una constante del codigo, no una tabla: el catalogo es parte del
   * contrato de la API y se versiona con los endpoints que lo exigen. Asi que
   * esto no consulta nada; lo unico que toca la base es la sesion y el chequeo
   * del permiso.
   */
  listPermissions: PermissionHandler<EffectivePermissions> = () => {
    const data: PermissionView[] = Object.entries(PERMISSIONS).map(
      ([code, description]) => ({
        code: code as Permission,
        description,
        tenantWide: TENANT_WIDE_PERMISSIONS.includes(code as Permission),
      }),
    );

    return Promise.resolve({
      status: 200,
      body: { data },
      // Sin cache: el catalogo cambia con cada version del servidor, y un
      // permiso nuevo que el navegador no ve es un permiso que el Dueno no
      // puede otorgar.
      beforeSend: (res) => {
        res.setHeader('Cache-Control', 'no-store');
      },
    });
  };
}
