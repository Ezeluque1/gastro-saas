import type { PermissionHandler } from '../../../shared/http/index.js';
import type {
  AccountsService,
  TemporaryPasswordIssued,
} from '../application/accounts.service.js';
import type { EffectivePermissions } from '../domain/effective-permissions.js';
import type { UserDetail, UserFilters, UserSummary } from '../domain/user.repository.js';

/**
 * Controller de las cuentas de usuario.
 *
 * Traduce la request a una llamada al service y el resultado a una respuesta.
 * No tiene reglas: los 404, 409 y 422 los decide el service.
 */

type Handler = PermissionHandler<EffectivePermissions>;

/** Sin cache: un cambio de rol o una baja tienen que verse en la proxima carga. */
const noStore = (res: { setHeader: (k: string, v: string) => void }): void => {
  res.setHeader('Cache-Control', 'no-store');
};

interface UserView {
  readonly id: string;
  readonly login: string;
  readonly name: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly active: boolean;
  readonly mustChangePassword: boolean;
  readonly passwordExpiresAt: string | null;
  readonly version: number;
  readonly createdAt: string;
}

function toView(user: UserSummary): UserView {
  return {
    id: user.id,
    login: user.login,
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified,
    active: user.active,
    mustChangePassword: user.mustChangePassword,
    passwordExpiresAt: user.passwordExpiresAt?.toISOString() ?? null,
    version: user.version,
    createdAt: user.createdAt.toISOString(),
  };
}

function toDetailView(user: UserDetail): UserView & { branchRoles: unknown } {
  return {
    ...toView(user),
    branchRoles: user.branchRoles.map((br) => ({
      branchId: br.branchId,
      branchName: br.branchName,
      roleId: br.roleId,
      roleName: br.roleName,
      templateKey: br.templateKey,
    })),
  };
}

/**
 * La respuesta de las dos operaciones que emiten una clave temporal.
 *
 * La clave va en el cuerpo y en claro: es la UNICA vez que existe fuera de su
 * hash. El frontend la muestra una vez y no la guarda.
 */
function issuedBody(issued: TemporaryPasswordIssued): unknown {
  return {
    user: toDetailView(issued.user),
    temporaryPassword: issued.temporaryPassword,
    temporaryPasswordExpiresAt: issued.expiresAt.toISOString(),
  };
}

export class AccountsController {
  constructor(private readonly service: AccountsService) {}

  /** `GET /users` */
  list: Handler = async ({ req, tx }) => {
    const query = (req.validatedQuery ?? {}) as UserFilters;

    const users = await this.service.list(tx, query);

    return {
      status: 200,
      body: { data: users.map(toView) },
      beforeSend: noStore,
    };
  };

  /** `GET /users/:id` — con sus sucursales y roles. */
  get: Handler = async ({ req, tx }) => {
    const { id } = req.params as { id: string };

    return {
      status: 200,
      body: toDetailView(await this.service.get(tx, id)),
      beforeSend: noStore,
    };
  };

  /** `POST /users` — crea el usuario y devuelve su clave temporal. */
  create: Handler = async ({ req, tx, tenant, session, permissions }) => {
    const body = req.body as {
      login: string;
      name: string;
      email?: string | null;
      branchRoles: { branchId: string | null; roleId: string }[];
    };

    const issued = await this.service.create(
      tx,
      tenant.id,
      { userId: session.userId, permissions },
      {
        login: body.login,
        name: body.name,
        email: body.email ?? null,
        branchRoles: body.branchRoles,
      },
    );

    return {
      status: 201,
      body: issuedBody(issued),
      beforeSend: (res) => {
        noStore(res);
        res.setHeader('Location', `/l/${tenant.slug}/api/v1/users/${issued.user.id}`);
      },
    };
  };

  /** `PATCH /users/:id` — nombre y email, con `version`. */
  update: Handler = async ({ req, tx, tenant, session, permissions }) => {
    const { id } = req.params as { id: string };
    const body = req.body as { name: string; email: string | null; version: number };

    const user = await this.service.updateProfile(
      tx,
      tenant.id,
      { userId: session.userId, permissions },
      { userId: id, name: body.name, email: body.email, version: body.version },
    );

    return { status: 200, body: toDetailView(user), beforeSend: noStore };
  };

  /** `PUT /users/:id/branch-roles` — reemplaza las asignaciones. */
  replaceBranchRoles: Handler = async ({ req, tx, tenant, session, permissions }) => {
    const { id } = req.params as { id: string };
    const body = req.body as {
      branchRoles: { branchId: string | null; roleId: string }[];
      version: number;
    };

    const user = await this.service.replaceBranchRoles(
      tx,
      tenant.id,
      { userId: session.userId, permissions },
      { userId: id, branchRoles: body.branchRoles, version: body.version },
    );

    return { status: 200, body: toDetailView(user), beforeSend: noStore };
  };

  /** `DELETE /users/:id?version=N` — baja logica y cierre de sesiones. */
  deactivate: Handler = async ({ req, tx, tenant, session, permissions }) => {
    const { id } = req.params as { id: string };
    const { version } = req.validatedQuery as { version: number };

    await this.service.deactivate(
      tx,
      tenant.id,
      { userId: session.userId, permissions },
      { userId: id, version },
    );

    return { status: 204 };
  };

  /** `POST /users/:id/reactivate` — deshace la baja. */
  reactivate: Handler = async ({ req, tx, tenant, session, permissions }) => {
    const { id } = req.params as { id: string };
    const body = req.body as { version: number };

    const user = await this.service.reactivate(
      tx,
      tenant.id,
      { userId: session.userId, permissions },
      { userId: id, version: body.version },
    );

    return { status: 200, body: toDetailView(user), beforeSend: noStore };
  };

  /** `POST /users/:id/reset-password` — clave temporal nueva. */
  resetPassword: Handler = async ({ req, tx, tenant, session, permissions }) => {
    const { id } = req.params as { id: string };

    const issued = await this.service.resetPassword(
      tx,
      tenant.id,
      { userId: session.userId, permissions },
      id,
    );

    return { status: 200, body: issuedBody(issued), beforeSend: noStore };
  };

  /** `DELETE /users/:id/sessions` — cierra las sesiones sin tocar la clave. */
  revokeSessions: Handler = async ({ req, tx, tenant, session, permissions }) => {
    const { id } = req.params as { id: string };

    await this.service.revokeSessions(
      tx,
      tenant.id,
      { userId: session.userId, permissions },
      id,
    );

    return { status: 204 };
  };
}
