import type { Tx } from '../../../shared/db/index.js';
import {
  NotFoundError,
  ValidationError,
  VersionConflictError,
} from '../../../shared/errors/index.js';
import type { AuditService } from '../../audit/index.js';
import {
  canDeactivateBranch,
  lastBranchError,
  planLimitReachedError,
} from '../domain/branch.js';
import type {
  BranchRepository,
  BranchView,
  TenantPlanInfo,
} from '../domain/branch.repository.js';
import {
  checkSchedule,
  describeScheduleProblem,
  type Schedule,
} from '../domain/schedule.js';

/**
 * Casos de uso de las sucursales y del propio local.
 *
 * Las mismas tres reglas que el resto de la fase 2: el 404 tapa lo de otros
 * locales, el 409 sale del UPDATE con la version en el `WHERE`, y la auditoria
 * va en la misma transaccion.
 *
 * docs/Backend: "Endpoints por modulo" (Local, ajustes, sucursales y medios de
 * pago).
 */

const ENTITY = 'branches';

/** De donde sale el alcance de sucursales del usuario que pregunta. */
export interface BranchScope {
  /** Si ve TODAS las del local: Dueno, o cualquiera con asignacion global. */
  readonly all: boolean;
  /** Las sucursales en las que tiene asignacion, si no ve todas. */
  readonly branchIds: readonly string[];
}

export interface BranchInput {
  readonly name: string;
  readonly address: string | null;
  readonly phone: string | null;
  readonly schedule: Schedule;
}

export class BranchesService {
  constructor(
    private readonly repo: BranchRepository,
    private readonly audit: AuditService,
  ) {}

  /** El local con su plan y sus topes. `GET /tenant`. */
  loadTenant(tx: Tx): Promise<TenantPlanInfo> {
    return this.repo.loadPlanInfo(tx);
  }

  /**
   * Las sucursales del alcance del usuario.
   *
   * El documento dice "las del alcance del usuario", y eso importa: un Encargado
   * asignado a una sucursal no tiene por que ver el resto de la estructura del
   * local. Quien tiene asignacion global (`branch_id` nulo) ve todas, porque su
   * rol ya vale en todas.
   */
  list(tx: Tx, scope: BranchScope): Promise<readonly BranchView[]> {
    return this.repo.list(tx, scope.all ? {} : { branchIds: scope.branchIds });
  }

  async get(tx: Tx, scope: BranchScope, branchId: string): Promise<BranchView> {
    const branch = await this.require(tx, branchId);

    // Fuera del alcance responde 404 y no 403: igual que con RLS, no se puede
    // averiguar que sucursales tiene el local desde una cuenta que no las ve.
    if (!scope.all && !scope.branchIds.includes(branchId)) {
      throw new NotFoundError('La sucursal no existe.');
    }

    return branch;
  }

  async create(
    tx: Tx,
    tenantId: string,
    actorUserId: string,
    data: BranchInput,
  ): Promise<BranchView> {
    this.validateSchedule(data.schedule);

    const plan = await this.repo.loadPlanInfo(tx);

    // El tope se cuenta sobre las ACTIVAS: una sucursal dada de baja no ocupa
    // lugar, porque ya no se opera en ella.
    if (plan.activeBranches >= plan.maxBranches) {
      throw planLimitReachedError(plan.maxBranches);
    }

    // Sin manejo de nombre repetido: `branches` NO tiene indice unico sobre
    // (tenant_id, name) — a diferencia de `roles`, que si lo tiene. Ver el
    // pendiente del README: puede ser un olvido del esquema o una decision, y
    // agregar la restriccion es un cambio de contrato que no corresponde
    // inventar aca.
    const branchId = await this.repo.create(tx, { tenantId, ...data });

    const branch = await this.require(tx, branchId);

    await this.audit.record(tx, tenantId, {
      userId: actorUserId,
      entity: ENTITY,
      entityId: branchId,
      action: 'created',
      after: { name: branch.name, address: branch.address, schedule: branch.schedule },
    });

    return branch;
  }

  async update(
    tx: Tx,
    tenantId: string,
    actorUserId: string,
    data: BranchInput & { branchId: string; version: number },
  ): Promise<BranchView> {
    this.validateSchedule(data.schedule);

    const antes = await this.require(tx, data.branchId);

    const updated = await this.repo.update(tx, data);

    if (updated === null) throw new VersionConflictError(antes.version);

    await this.audit.record(tx, tenantId, {
      userId: actorUserId,
      entity: ENTITY,
      entityId: data.branchId,
      action: 'updated',
      before: { name: antes.name, address: antes.address, schedule: antes.schedule },
      after: { name: data.name, address: data.address, schedule: data.schedule },
    });

    return this.require(tx, data.branchId);
  }

  async deactivate(
    tx: Tx,
    tenantId: string,
    actorUserId: string,
    data: { branchId: string; version: number },
  ): Promise<void> {
    const antes = await this.require(tx, data.branchId);

    if (!canDeactivateBranch(await this.repo.countOtherActive(tx, data.branchId))) {
      throw lastBranchError();
    }

    const updated = await this.repo.deactivate(tx, data);

    if (updated === null) throw new VersionConflictError(antes.version);

    await this.audit.record(tx, tenantId, {
      userId: actorUserId,
      entity: ENTITY,
      entityId: data.branchId,
      action: 'deactivated',
      before: { active: true, name: antes.name },
      after: { active: false },
    });
  }

  /* ------------------------------------------------------------------------ */

  private async require(tx: Tx, branchId: string): Promise<BranchView> {
    const branch = await this.repo.findById(tx, branchId);

    if (branch === null) throw new NotFoundError('La sucursal no existe.');

    return branch;
  }

  /**
   * Valida el horario con la regla del dominio.
   *
   * Va en el service y no en el esquema de Zod porque la regla —solapamientos,
   * tramos que cruzan la medianoche— no se expresa bien con un esquema, y
   * tenerla en `domain/` la deja probada sin base de datos.
   */
  private validateSchedule(schedule: Schedule): void {
    const problema = checkSchedule(schedule);

    if (problema === null) return;

    throw new ValidationError([
      {
        code: 'invalid_schedule',
        detail: describeScheduleProblem(problema),
        pointer: `/schedule/${problema.day}`,
      },
    ]);
  }
}
