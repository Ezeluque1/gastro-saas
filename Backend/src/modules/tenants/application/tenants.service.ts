import type { Tx } from '../../../shared/db/index.js';
import type { NewTenant, ResolvedTenant } from '../domain/tenant.js';
import type {
  TenantRepository,
  TenantResolverPort,
} from '../domain/tenant.repository.js';

/**
 * Casos de uso del modulo `tenants`.
 *
 * Recibe sus dependencias por constructor, y son las INTERFACES de `domain/`,
 * no las implementaciones: eso es lo que permite probar el service con dobles,
 * sin base de datos, y lo que mantiene la dependencia apuntando hacia adentro.
 *
 * No instancia nada: las implementaciones concretas se inyectan desde
 * `tenants.module.ts`, que es el unico lugar que las conoce.
 *
 * No conoce `req` ni `res`: todo lo HTTP vive en `api/`.
 *
 * docs/Backend: "Capas dentro de cada modulo" y "Alta de locales".
 */

export interface CreatedTenantParts {
  readonly tenantId: string;
  readonly branchId: string;
  readonly cashRegisterId: string;
  readonly paymentMethods: number;
}

export class TenantsService {
  constructor(
    private readonly repo: TenantRepository,
    private readonly resolver: TenantResolverPort,
  ) {}

  /**
   * Resuelve el slug de la URL al local.
   *
   * Es la unica consulta del login que corre fuera de RLS, porque pasa antes de
   * saber a que local pertenece la request. Va por la funcion
   * `resolve_tenant_by_slug`, que es SECURITY DEFINER y devuelve solo el id y
   * el estado.
   *
   * Devuelve `null` si el local no existe, sin distinguir de ningun otro caso:
   * el login responde el mismo error para local inexistente, usuario
   * inexistente y clave incorrecta, asi no se pueden enumerar los locales de la
   * plataforma.
   *
   * Cada llamada queda registrada en `platform_audit_log`, incluidas las que no
   * encuentran nada: eso es lo que deja rastro de alguien probando nombres.
   */
  async resolveBySlug(slug: string): Promise<ResolvedTenant | null> {
    return this.resolver.resolveBySlug(slug);
  }

  /**
   * Crea el local, su configuracion, la primera sucursal, su caja y los medios
   * de pago por defecto.
   *
   * Recibe el `tenantId` ya generado y la transaccion ya abierta con ese id
   * como contexto: no abre transaccion propia. Quien orquesta el alta completa
   * es el modulo `platform`, que suma los roles y el Dueno dentro de la MISMA
   * transaccion.
   *
   * No valida si el slug ya existe: eso lo chequea `platform` antes de empezar.
   * Si igual hubiera una carrera, la restriccion unica de `tenants.slug` la
   * corta.
   */
  async createCore(
    tx: Tx,
    tenantId: string,
    input: NewTenant,
  ): Promise<CreatedTenantParts> {
    const planId = await this.repo.findBasePlanId(tx);

    if (planId === null) {
      throw new Error(
        'No hay un plan Base activo. Aplica las migraciones antes de dar de alta un local.',
      );
    }

    await this.repo.createTenant(tx, {
      id: tenantId,
      name: input.name,
      slug: input.slug,
      planId,
    });

    await this.repo.createSettings(tx, {
      tenantId,
      timezone: input.timezone,
      businessDayCutoff: input.businessDayCutoff,
      egressLimitAmount: input.egressLimitAmount,
      egressShiftLimitAmount: input.egressShiftLimitAmount,
    });

    const branchId = await this.repo.createBranch(tx, {
      tenantId,
      name: input.branchName,
    });

    // Toda sucursal arranca con una caja: sin caja no se puede cobrar, y el
    // local tiene que poder operar el primer dia sin configurar nada.
    const cashRegisterId = await this.repo.createCashRegister(tx, {
      tenantId,
      branchId,
      name: 'Caja 1',
    });

    const paymentMethods = await this.repo.createDefaultPaymentMethods(tx, tenantId);

    return { tenantId, branchId, cashRegisterId, paymentMethods };
  }
}
