import type { Tx } from '../../../shared/db/index.js';

import type { Schedule } from './schedule.js';

/** Una sucursal, como se expone. */
export interface BranchView {
  readonly id: string;
  readonly name: string;
  readonly address: string | null;
  readonly phone: string | null;
  readonly schedule: Schedule;
  readonly active: boolean;
  readonly version: number;
  /** Cajas fisicas de la sucursal. Las abre y cierra la Fase 6. */
  readonly cashRegisters: number;
}

/** Lo que el local necesita saber de si mismo para decidir el tope. */
export interface TenantPlanInfo {
  readonly tenantId: string;
  readonly name: string;
  readonly slug: string;
  readonly status: string;
  readonly planName: string;
  readonly maxBranches: number;
  readonly activeBranches: number;
}

export interface BranchRepository {
  /**
   * Las sucursales del local.
   *
   * `onlyActive` deja afuera las dadas de baja. `branchIds` limita a un
   * conjunto, que es como se aplica "las del alcance del usuario".
   */
  list(
    tx: Tx,
    filters: { onlyActive?: boolean; branchIds?: readonly string[] },
  ): Promise<readonly BranchView[]>;

  /** `null` si no existe en este local. */
  findById(tx: Tx, branchId: string): Promise<BranchView | null>;

  create(
    tx: Tx,
    data: {
      tenantId: string;
      name: string;
      address: string | null;
      phone: string | null;
      schedule: Schedule;
    },
  ): Promise<string>;

  /** `null` si la version no era la actual. */
  update(
    tx: Tx,
    data: {
      branchId: string;
      name: string;
      address: string | null;
      phone: string | null;
      schedule: Schedule;
      version: number;
    },
  ): Promise<{ version: number } | null>;

  /** Baja logica. `null` si la version no era la actual. */
  deactivate(
    tx: Tx,
    data: { branchId: string; version: number },
  ): Promise<{ version: number } | null>;

  /** Cuantas OTRAS sucursales activas tiene el local. */
  countOtherActive(tx: Tx, exceptBranchId: string): Promise<number>;

  /** El local con su plan y su cuenta de sucursales activas. */
  loadPlanInfo(tx: Tx): Promise<TenantPlanInfo>;
}
