import type { PermissionHandler } from '../../../shared/http/index.js';
import type { EffectivePermissions } from '../../users/index.js';
import type { BranchScope, BranchesService } from '../application/branches.service.js';
import type { BranchView, TenantPlanInfo } from '../domain/branch.repository.js';
import type { Schedule } from '../domain/schedule.js';

/**
 * Controller de las sucursales y del local.
 *
 * **Sobre el import de `users`.** Es `import type`, y eso es lo que lo hace
 * seguro: `verbatimModuleSyntax` lo borra al compilar, asi que no queda ningun
 * `require` en el JS y el grafo de modulos en ejecucion no cambia — `users` sigue
 * siendo el que importa a `tenants` y no al reves. Lo que NO se puede es traer
 * valores (la politica de permisos), y por eso esa llega armada desde
 * `src/app.ts`.
 *
 * La alternativa era declarar aca una copia reducida del tipo, y se descarto:
 * dos definiciones de lo mismo terminan difiriendo, y encima la copia rompia la
 * contravarianza de `can`, asi que tampoco compilaba sin genericos de mas.
 */

type Handler = PermissionHandler<EffectivePermissions>;

const noStore = (res: { setHeader: (k: string, v: string) => void }): void => {
  res.setHeader('Cache-Control', 'no-store');
};

/**
 * El alcance de sucursales del usuario.
 *
 * Ve TODAS si es Dueno, o si tiene algun permiso de alcance total — lo que
 * significa que su rol esta asignado con `branch_id` nulo, o sea en todas las
 * sucursales. Si no, ve solo aquellas donde tiene asignacion.
 */
function scopeOf(permissions: EffectivePermissions): BranchScope {
  if (permissions.isOwner || permissions.tenantWide.length > 0) {
    return { all: true, branchIds: [] };
  }

  return { all: false, branchIds: Object.keys(permissions.byBranch) };
}

interface BranchBody {
  readonly name: string;
  readonly address?: string | null;
  readonly phone?: string | null;
  readonly schedule?: Schedule;
  readonly version?: number;
}

function toView(branch: BranchView): unknown {
  return {
    id: branch.id,
    name: branch.name,
    address: branch.address,
    phone: branch.phone,
    schedule: branch.schedule,
    active: branch.active,
    version: branch.version,
    cashRegisters: branch.cashRegisters,
  };
}

function toTenantView(info: TenantPlanInfo): unknown {
  return {
    id: info.tenantId,
    name: info.name,
    slug: info.slug,
    status: info.status,
    plan: { name: info.planName, maxBranches: info.maxBranches },
    // Cuantas quedan: le ahorra al frontend repetir la resta para decidir si
    // muestra el boton de crear sucursal.
    branches: {
      active: info.activeBranches,
      remaining: Math.max(0, info.maxBranches - info.activeBranches),
    },
  };
}

export class BranchesController {
  constructor(private readonly service: BranchesService) {}

  /** `GET /tenant` — el local, su plan y sus topes. */
  tenant: Handler = async ({ tx }) => ({
    status: 200,
    body: toTenantView(await this.service.loadTenant(tx)),
    beforeSend: noStore,
  });

  /** `GET /branches` — las del alcance del usuario. */
  list: Handler = async ({ tx, permissions }) => {
    const branches = await this.service.list(tx, scopeOf(permissions));

    return { status: 200, body: { data: branches.map(toView) }, beforeSend: noStore };
  };

  /** `GET /branches/:id` */
  get: Handler = async ({ req, tx, permissions }) => {
    const { id } = req.params as { id: string };

    return {
      status: 200,
      body: toView(await this.service.get(tx, scopeOf(permissions), id)),
      beforeSend: noStore,
    };
  };

  /** `POST /branches` */
  create: Handler = async ({ req, tx, tenant, session }) => {
    const body = req.body as BranchBody;

    const branch = await this.service.create(tx, tenant.id, session.userId, {
      name: body.name,
      address: body.address ?? null,
      phone: body.phone ?? null,
      schedule: body.schedule ?? {},
    });

    return {
      status: 201,
      body: toView(branch),
      beforeSend: (res) => {
        noStore(res);
        res.setHeader('Location', `/l/${tenant.slug}/api/v1/branches/${branch.id}`);
      },
    };
  };

  /** `PATCH /branches/:id` — nombre, direccion, telefono y horarios. */
  update: Handler = async ({ req, tx, tenant, session }) => {
    const { id } = req.params as { id: string };
    const body = req.body as Required<BranchBody>;

    const branch = await this.service.update(tx, tenant.id, session.userId, {
      branchId: id,
      name: body.name,
      address: body.address,
      phone: body.phone,
      schedule: body.schedule,
      version: body.version,
    });

    return { status: 200, body: toView(branch), beforeSend: noStore };
  };

  /** `DELETE /branches/:id?version=N` — baja logica. */
  deactivate: Handler = async ({ req, tx, tenant, session }) => {
    const { id } = req.params as { id: string };
    const { version } = req.validatedQuery as { version: number };

    await this.service.deactivate(tx, tenant.id, session.userId, {
      branchId: id,
      version,
    });

    return { status: 204 };
  };
}
