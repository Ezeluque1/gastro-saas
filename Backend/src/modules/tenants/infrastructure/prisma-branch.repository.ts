import type { Tx } from '../../../shared/db/index.js';
import type {
  BranchRepository,
  BranchView,
  TenantPlanInfo,
} from '../domain/branch.repository.js';
import type { Schedule } from '../domain/schedule.js';

/**
 * Implementacion de `BranchRepository` con Prisma Client.
 *
 * RLS limita todo al local de la sesion, asi que ninguna consulta filtra por
 * `tenant_id` a mano. La excepcion es `loadPlanInfo`, que lee `plans`: esa
 * tabla es de plataforma y NO tiene RLS de tenant, asi que se llega a ella por
 * la relacion desde `tenants`, que si la tiene.
 */

const FIELDS = {
  id: true,
  name: true,
  address: true,
  phone: true,
  schedule: true,
  active: true,
  version: true,
  _count: { select: { cashRegisters: true } },
} as const;

interface Row {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  schedule: unknown;
  active: boolean;
  version: number;
  _count: { cashRegisters: number };
}

/**
 * El horario, listo para el jsonb.
 *
 * Prisma exige un tipo con firma de indice (`InputJsonValue`) y `Schedule` no
 * la tiene, aunque su contenido ya ES JSON valido. El cast vive en un solo lugar
 * para que no se repita en cada escritura, y es seguro porque lo que llega paso
 * por `checkSchedule`.
 */
function toJson(schedule: Schedule): object {
  return schedule;
}

/**
 * El horario como viene del jsonb.
 *
 * Se confia en lo que se guardo, porque la escritura lo valido con
 * `checkSchedule`. NO se vuelve a validar al leer: un dato viejo que hoy no
 * pasara la validacion se convertiria en un 500 en la pantalla de edicion, que
 * es justo donde el Dueno iria a corregirlo.
 */
function toSchedule(value: unknown): Schedule {
  // Sin cast: `??` estrecha `unknown` a `{}`, y como todas las claves de
  // `Schedule` son opcionales, `{}` ya lo satisface. O sea que el compilador
  // acepta esto sin que nadie mienta — pero tampoco garantiza la forma: si la
  // fila tuviera basura, saldria en la respuesta tal cual y no como un error.
  // Es la decision de arriba.
  return value ?? {};
}

function toView(row: Row): BranchView {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    phone: row.phone,
    schedule: toSchedule(row.schedule),
    active: row.active,
    version: row.version,
    cashRegisters: row._count.cashRegisters,
  };
}

export class PrismaBranchRepository implements BranchRepository {
  async list(
    tx: Tx,
    filters: { onlyActive?: boolean; branchIds?: readonly string[] },
  ): Promise<readonly BranchView[]> {
    const rows = await tx.branch.findMany({
      where: {
        ...(filters.onlyActive === true ? { active: true } : {}),
        ...(filters.branchIds === undefined
          ? {}
          : { id: { in: [...filters.branchIds] } }),
      },
      // Las activas primero, despues por nombre: es el orden en que se las
      // elige en una pantalla.
      orderBy: [{ active: 'desc' }, { name: 'asc' }],
      select: FIELDS,
    });

    return rows.map(toView);
  }

  async findById(tx: Tx, branchId: string): Promise<BranchView | null> {
    const row = await tx.branch.findFirst({ where: { id: branchId }, select: FIELDS });

    return row === null ? null : toView(row);
  }

  async create(
    tx: Tx,
    data: {
      tenantId: string;
      name: string;
      address: string | null;
      phone: string | null;
      schedule: Schedule;
    },
  ): Promise<string> {
    const row = await tx.branch.create({
      data: {
        tenantId: data.tenantId,
        name: data.name,
        address: data.address,
        phone: data.phone,
        schedule: toJson(data.schedule),
      },
      select: { id: true },
    });

    return row.id;
  }

  async update(
    tx: Tx,
    data: {
      branchId: string;
      name: string;
      address: string | null;
      phone: string | null;
      schedule: Schedule;
      version: number;
    },
  ): Promise<{ version: number } | null> {
    const { count } = await tx.branch.updateMany({
      where: { id: data.branchId, version: data.version },
      data: {
        name: data.name,
        address: data.address,
        phone: data.phone,
        schedule: toJson(data.schedule),
        version: { increment: 1 },
      },
    });

    return count === 0 ? null : { version: data.version + 1 };
  }

  async deactivate(
    tx: Tx,
    data: { branchId: string; version: number },
  ): Promise<{ version: number } | null> {
    // Solo `active`, igual que la baja de un usuario: `deleted_at` queda
    // reservado para un borrado real. Una sucursal con historial no se borra —
    // el `onDelete: Restrict` de `cash_registers` tampoco lo dejaria.
    const { count } = await tx.branch.updateMany({
      where: { id: data.branchId, version: data.version },
      data: { active: false, version: { increment: 1 } },
    });

    return count === 0 ? null : { version: data.version + 1 };
  }

  async countOtherActive(tx: Tx, exceptBranchId: string): Promise<number> {
    return tx.branch.count({
      where: { id: { not: exceptBranchId }, active: true, deletedAt: null },
    });
  }

  async loadPlanInfo(tx: Tx): Promise<TenantPlanInfo> {
    // `findFirstOrThrow` sin `where`: RLS deja exactamente una fila visible, la
    // del local de la sesion. Si no hubiera ninguna, el contexto de tenant
    // estaria roto y fallar es lo correcto.
    const tenant = await tx.tenant.findFirstOrThrow({
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        plan: { select: { name: true, maxBranches: true } },
        _count: { select: { branches: true } },
      },
    });

    const activeBranches = await tx.branch.count({
      where: { active: true, deletedAt: null },
    });

    return {
      tenantId: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      status: tenant.status,
      planName: tenant.plan.name,
      maxBranches: tenant.plan.maxBranches,
      activeBranches,
    };
  }
}
