import type { Tx } from '../../../shared/db/index.js';

/**
 * Puerto para armar la respuesta de `GET /auth/me`.
 *
 * Es una lectura que cruza varias tablas de otros modulos (usuarios, roles,
 * sucursales, configuracion). Se declara como puerto propio para que el caso
 * de uso no dependa de como se consulta.
 */

export interface MeAssignment {
  readonly branchId: string | null;
  readonly branchName: string | null;
  readonly roleId: string;
  readonly roleName: string;
  readonly templateKey: string | null;
  readonly permissions: readonly string[];
}

export interface MeData {
  readonly user: {
    readonly id: string;
    readonly login: string;
    readonly name: string;
    readonly email: string | null;
    readonly emailVerified: boolean;
    readonly mustChangePassword: boolean;
  };
  readonly tenant: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly status: string;
  };
  readonly settings: {
    readonly timezone: string;
    readonly businessDayCutoff: string;
  };
  readonly assignments: readonly MeAssignment[];
}

export interface MeRepository {
  /** `null` si el usuario ya no esta: la sesion quedo vieja. */
  load(tx: Tx, userId: string): Promise<MeData | null>;
}
