import type { Tx } from '../../../shared/db/index.js';
import {
  createActivationToken,
  type ActivationToken,
} from '../domain/activation-token.js';
import { ROLE_TEMPLATES, type RoleTemplateKey } from '../domain/permissions.js';
import type { TenantProvisioning } from '../domain/user.repository.js';

/**
 * Casos de uso del modulo `users`.
 *
 * Recibe el puerto por constructor, no la implementacion. Las reglas puras
 * (catalogo de permisos, plantilla de roles, tokens de activacion) siguen en
 * `domain/` como funciones sin estado: meterlas en esta clase no aportaria
 * nada y perderian sus pruebas sin base de datos.
 *
 * docs/Backend: "Permisos por defecto de cada rol" y "Alta de locales".
 */

export interface CreatedRoles {
  readonly byKey: Readonly<Record<RoleTemplateKey, string>>;
  readonly permissionRows: number;
}

export interface CreatedOwner {
  readonly userId: string;
  /** Se muestra una sola vez. En la base solo queda su hash. */
  readonly activationToken: string;
  readonly activationExpiresAt: Date;
}

export class UsersService {
  constructor(private readonly repo: TenantProvisioning) {}

  /**
   * Crea los cuatro roles base del local, copiados de la plantilla.
   *
   * El Dueno se crea SIN filas en `role_permissions`: sus permisos se calculan
   * en el codigo a partir de `template_key = 'owner'`. Es deliberado — asi un
   * permiso nuevo del catalogo le llega solo, sin migrar datos y sin riesgo de
   * que un local quede con un Dueno al que le falta algo.
   *
   * Cambiar la plantilla despues NO modifica los roles de los locales ya
   * creados: para eso va una migracion.
   */
  async createBaseRoles(tx: Tx, tenantId: string): Promise<CreatedRoles> {
    const byKey = {} as Record<RoleTemplateKey, string>;
    let permissionRows = 0;

    for (const template of ROLE_TEMPLATES) {
      const roleId = await this.repo.createRole(tx, {
        tenantId,
        name: template.name,
        isSystem: template.isSystem,
        templateKey: template.key,
      });

      byKey[template.key] = roleId;

      permissionRows += await this.repo.grantPermissions(tx, {
        tenantId,
        roleId,
        permissions: template.permissions,
      });
    }

    return { byKey, permissionRows };
  }

  /**
   * Crea el primer Dueno del local, con su link de activacion.
   *
   * Queda sin contrasena: la elige al activar, asi el administrador que da de
   * alta el local nunca la conoce. El rol se asigna con alcance total
   * (`branchId` nulo) porque el Dueno administra el local entero.
   *
   * El email NO se marca como verificado: lo verifica el mismo link de
   * activacion. Hasta entonces no puede recuperar su clave por email, y es
   * correcto que sea asi.
   */
  async createOwner(
    tx: Tx,
    data: {
      tenantId: string;
      ownerRoleId: string;
      login: string;
      name: string;
      email: string;
    },
    // Se puede inyectar para que una prueba use un token conocido.
    token: ActivationToken = createActivationToken(),
  ): Promise<CreatedOwner> {
    const userId = await this.repo.createUser(tx, {
      tenantId: data.tenantId,
      login: data.login,
      name: data.name,
      email: data.email,
      activationTokenHash: token.tokenHash,
      activationExpiresAt: token.expiresAt,
    });

    await this.repo.assignRole(tx, {
      tenantId: data.tenantId,
      userId,
      branchId: null,
      roleId: data.ownerRoleId,
    });

    return {
      userId,
      activationToken: token.token,
      activationExpiresAt: token.expiresAt,
    };
  }
}
