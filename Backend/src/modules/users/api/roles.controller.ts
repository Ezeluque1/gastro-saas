import type { PermissionHandler } from '../../../shared/http/index.js';
import type { RolesService } from '../application/roles.service.js';
import type { EffectivePermissions } from '../domain/effective-permissions.js';
import type { Permission } from '../domain/permissions.js';
import type { RoleDetail, RoleSummary } from '../domain/roles.repository.js';

/**
 * Controller de los roles.
 *
 * Traduce la request a una llamada al service y el resultado a una respuesta.
 * No tiene reglas: los 404, 409 y 422 los decide el service, y salen por el
 * manejador central de errores.
 *
 * Todas las rutas exigen `roles.manage` con alcance total, asi que el handler
 * recibe la sesion y los permisos ya verificados.
 */

type Handler = PermissionHandler<EffectivePermissions>;

/** Como se expone un rol. */
interface RoleView {
  readonly id: string;
  readonly name: string;
  /** Rol base del local: no se borra. Se puede renombrar. */
  readonly isSystem: boolean;
  /** Clave de plantilla, para que el frontend reconozca al Dueno. */
  readonly templateKey: string | null;
  /** La version que hay que mandar de vuelta al modificar. */
  readonly version: number;
  readonly users: number;
  readonly permissionCount: number;
}

interface RoleDetailView extends RoleView {
  readonly permissions: readonly Permission[];
  /**
   * Si los permisos de este rol se pueden editar.
   *
   * Lo decide el servidor y no el frontend repitiendo la regla: el Dueno tiene
   * todos los permisos por calculo, asi que su conjunto no se edita.
   */
  readonly permissionsEditable: boolean;
}

function toView(role: RoleSummary): RoleView {
  return {
    id: role.id,
    name: role.name,
    isSystem: role.isSystem,
    templateKey: role.templateKey,
    version: role.version,
    users: role.users,
    permissionCount: role.permissionCount,
  };
}

function toDetailView(role: RoleDetail): RoleDetailView {
  return {
    ...toView(role),
    permissions: role.permissions,
    permissionsEditable: role.templateKey !== 'owner',
  };
}

/** Sin cache: un cambio de permisos tiene que verse en la proxima carga. */
const noStore = (res: { setHeader: (k: string, v: string) => void }): void => {
  res.setHeader('Cache-Control', 'no-store');
};

export class RolesController {
  constructor(private readonly service: RolesService) {}

  /** `GET /roles` */
  list: Handler = async ({ tx }) => {
    const roles = await this.service.list(tx);

    return {
      status: 200,
      body: { data: roles.map(toView) },
      beforeSend: noStore,
    };
  };

  /** `GET /roles/:id` — con sus permisos. */
  get: Handler = async ({ req, tx }) => {
    const { id } = req.params as { id: string };

    return {
      status: 200,
      body: toDetailView(await this.service.get(tx, id)),
      beforeSend: noStore,
    };
  };

  /** `POST /roles` */
  create: Handler = async ({ req, tx, tenant, session }) => {
    const body = req.body as { name: string };

    const role = await this.service.create(tx, {
      tenantId: tenant.id,
      userId: session.userId,
      name: body.name,
    });

    return {
      status: 201,
      body: toDetailView(role),
      beforeSend: (res) => {
        noStore(res);
        res.setHeader('Location', `/l/${tenant.slug}/api/v1/roles/${role.id}`);
      },
    };
  };

  /** `PATCH /roles/:id` — el nombre, con `version`. */
  rename: Handler = async ({ req, tx, tenant, session }) => {
    const { id } = req.params as { id: string };
    const body = req.body as { name: string; version: number };

    const role = await this.service.rename(tx, {
      tenantId: tenant.id,
      userId: session.userId,
      roleId: id,
      name: body.name,
      version: body.version,
    });

    return { status: 200, body: toDetailView(role), beforeSend: noStore };
  };

  /** `PUT /roles/:id/permissions` — reemplaza el conjunto completo. */
  replacePermissions: Handler = async ({ req, tx, tenant, session }) => {
    const { id } = req.params as { id: string };
    const body = req.body as { permissions: Permission[]; version: number };

    const role = await this.service.replacePermissions(tx, {
      tenantId: tenant.id,
      userId: session.userId,
      roleId: id,
      permissions: body.permissions,
      version: body.version,
    });

    return { status: 200, body: toDetailView(role), beforeSend: noStore };
  };

  /** `DELETE /roles/:id?version=N` */
  remove: Handler = async ({ req, tx, tenant, session }) => {
    const { id } = req.params as { id: string };
    // `validatedQuery` y no `req.query`: en Express 5 la query es un getter, asi
    // que `validate()` deja aparte el valor ya convertido por Zod. Leer
    // `req.query` traeria la version como texto y la consulta fallaria.
    const { version } = req.validatedQuery as { version: number };

    await this.service.remove(tx, {
      tenantId: tenant.id,
      userId: session.userId,
      roleId: id,
      version,
    });

    return { status: 204 };
  };
}
