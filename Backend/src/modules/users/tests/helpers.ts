import { randomUUID } from 'node:crypto';

import { Router } from 'express';
import request from 'supertest';
import { expect } from 'vitest';

import { createApp } from '../../../app.js';
import { hashPassword } from '../../../shared/crypto/index.js';
import { withTenant } from '../../../shared/db/index.js';
import {
  branchFromQuery,
  permissionRoute,
  tenantFromSlug,
  tenantWide,
  type PermissionPolicy,
} from '../../../shared/http/index.js';
import { SESSION_COOKIE_NAME, authModule } from '../../auth/index.js';
import { platformModule } from '../../platform/index.js';
import { createTenantSchema, tenantsModule } from '../../tenants/index.js';
import type { EffectivePermissions, Permission } from '../index.js';
import { canUseSuspendedTenant, usersModule } from '../index.js';

/**
 * Lo compartido por las pruebas del modulo `users`.
 *
 * El local se arma SIEMPRE con `platformModule.service.createTenant`, el camino
 * real del alta: asi los cuatro roles base y sus permisos salen de la plantilla
 * y no de filas escritas a mano para que la prueba pase.
 *
 * `crearUsuario` escribe directo en la base, y eso es a proposito: sirve para
 * armar un escenario en una linea cuando el usuario es solo decorado del caso
 * que se prueba. Cuando lo que se prueba ES el alta, las pruebas de
 * `users.test.ts` usan `POST /users`, que es el camino real.
 */

export const CLAVE = 'una-clave-decente-2026';

/* -------------------------------------------------------------------------- */
/* Rutas de prueba del envoltorio de permisos                                 */
/* -------------------------------------------------------------------------- */

/**
 * La politica real: la sesion la valida `auth` y los permisos los carga
 * `users`. Es exactamente lo que van a inyectar los modulos de negocio.
 */
export const policy: PermissionPolicy<EffectivePermissions, Permission> = {
  cookieName: SESSION_COOKIE_NAME,
  validateSession: authModule.validateSession,
  loadPermissions: usersModule.loadPermissions,
  can: usersModule.can,
  canUseSuspendedTenant,
};

/**
 * Rutas de prueba, una por forma de alcance.
 *
 * Se prueban sobre rutas propias y no sobre un endpoint real porque
 * `permissionRoute` es de `shared/` y lo que importa verificar es su
 * comportamiento frente a cada combinacion de rol, permiso y sucursal. Es el
 * mismo criterio que `tests/integration/route-context.test.ts`.
 */
export function rutasDePrueba(): Router {
  const router = Router();
  const local = Router({ mergeParams: true });

  // El handler devuelve lo que decidio el envoltorio: si la respuesta llega, el
  // permiso se concedio.
  const eco = (ctx: {
    permissions: EffectivePermissions;
    branchId: string | null;
  }): Promise<{ status: number; body: unknown }> =>
    Promise.resolve({
      status: 200,
      body: {
        branchId: ctx.branchId,
        isOwner: ctx.permissions.isOwner,
        templateKeys: ctx.permissions.templateKeys,
      },
    });

  // Permiso de alcance total, declarado como tal.
  local.get('/prueba/roles', permissionRoute(policy, 'roles.manage', tenantWide, eco));

  // Permiso por sucursal, que sale del query string.
  local.get(
    '/prueba/pedidos',
    permissionRoute(policy, 'orders.view', branchFromQuery(), eco),
  );

  // Un permiso de alcance total evaluado POR SUCURSAL. No se concede nunca a
  // quien no sea Dueno, aunque su rol lo tenga: el precio es unico para el
  // local.
  local.get(
    '/prueba/precios',
    permissionRoute(policy, 'prices.edit', branchFromQuery(), eco),
  );

  router.use(
    '/l/:slug/api/v1',
    tenantFromSlug((slug) => tenantsModule.service.resolveBySlug(slug)),
    local,
  );

  return router;
}

/** La aplicacion real, con las rutas de prueba montadas encima. */
export const app = createApp({ routers: [rutasDePrueba()] });

/* -------------------------------------------------------------------------- */
/* Escenario                                                                  */
/* -------------------------------------------------------------------------- */

export interface LocalListo {
  readonly slug: string;
  readonly tenantId: string;
  readonly ownerUserId: string;
  readonly activationToken: string;
  readonly base: string;
}

export async function nuevoLocal(
  overrides: Record<string, unknown> = {},
): Promise<LocalListo> {
  const input = createTenantSchema.parse({
    name: 'Rotiseria de prueba',
    slug: `users-${randomUUID().slice(0, 8)}`,
    ownerName: 'Ana Perez',
    ownerEmail: `ana-${randomUUID().slice(0, 8)}@ejemplo.com`,
    ...overrides,
  });

  const result = await platformModule.service.createTenant(input);
  if (result.alreadyExisted) throw new Error('el local ya existia');

  return {
    slug: result.slug,
    tenantId: result.tenantId,
    ownerUserId: result.ownerUserId,
    activationToken: result.activationToken,
    base: `/l/${result.slug}/api/v1`,
  };
}

/** Las escrituras tienen que pasar la verificacion de origen. */
export function escritura(req: request.Test): request.Test {
  return req.set('Sec-Fetch-Site', 'same-origin').set('Content-Type', 'application/json');
}

/** Id de la primera (y por ahora unica) sucursal del local. */
export async function sucursalDe(local: LocalListo): Promise<string> {
  return withTenant(local.tenantId, async (tx) => {
    const branch = await tx.branch.findFirstOrThrow({ select: { id: true } });
    return branch.id;
  });
}

/**
 * Crea un usuario con clave y un rol de la plantilla.
 *
 * `branchId` nulo asigna el rol en TODAS las sucursales, que es lo que hace
 * valer los permisos de alcance total.
 */
export async function crearUsuario(
  local: LocalListo,
  data: { login: string; templateKey: string; branchId: string | null },
): Promise<string> {
  const passwordHash = await hashPassword(CLAVE);

  return withTenant(local.tenantId, async (tx) => {
    const role = await tx.role.findFirstOrThrow({
      where: { templateKey: data.templateKey },
      select: { id: true },
    });

    const user = await tx.user.create({
      data: {
        tenantId: local.tenantId,
        login: data.login,
        name: data.login,
        passwordHash,
      },
      select: { id: true },
    });

    await tx.userBranchRole.create({
      data: {
        tenantId: local.tenantId,
        userId: user.id,
        branchId: data.branchId,
        roleId: role.id,
      },
    });

    return user.id;
  });
}

/**
 * Suma un permiso a un rol de la plantilla, como lo haria el Dueno editandolo.
 *
 * Sirve para probar las reglas que NO dependen de la plantilla sino del alcance
 * de la asignacion: el Dueno puede darle `prices.edit` al Encargado, y la regla
 * de alcance total igual no lo concede por sucursal.
 */
export async function darPermisoAlRol(
  local: LocalListo,
  templateKey: string,
  permission: string,
): Promise<void> {
  await withTenant(local.tenantId, async (tx) => {
    const role = await tx.role.findFirstOrThrow({
      where: { templateKey },
      select: { id: true },
    });

    await tx.rolePermission.create({
      data: { tenantId: local.tenantId, roleId: role.id, permissionCode: permission },
    });
  });
}

/**
 * Cambia el estado del local.
 *
 * Con SQL directo y no con el cliente: cambiar el estado de un local es del
 * panel de plataforma (fase 8) y no hay endpoint que lo haga.
 */
export async function cambiarEstado(local: LocalListo, estado: string): Promise<void> {
  await withTenant(local.tenantId, async (tx) => {
    await tx.$executeRawUnsafe('UPDATE tenants SET status = $1::tenant_status', estado);
  });
}

/** Activa la cuenta del Dueno. */
export async function activar(local: LocalListo): Promise<void> {
  const res = await escritura(request(app).post(`${local.base}/auth/activate`)).send({
    token: local.activationToken,
    password: CLAVE,
  });

  expect(res.status, 'activacion').toBe(204);
}

/**
 * Abre una sesion y devuelve su cookie.
 *
 * La clave por defecto es la de los usuarios que crea `crearUsuario`. Los que
 * nacen por `POST /users` tienen una clave temporal generada, asi que hay que
 * pasarla.
 */
export async function entrar(
  local: LocalListo,
  login = 'dueno',
  password = CLAVE,
): Promise<string> {
  const res = await escritura(request(app).post(`${local.base}/auth/login`)).send({
    login,
    password,
  });

  expect(res.status, `login de ${login}`).toBe(200);

  const cookie = extraerCookie(res.headers['set-cookie']);
  expect(cookie, 'cookie de sesion').not.toBeNull();

  return cookie!;
}

/**
 * Entra con una clave temporal y la cambia, dejando la sesion lista para usar.
 *
 * Hace falta porque los endpoints de negocio rechazan a quien todavia no cambio
 * su clave temporal (403 `password_change_required`). Cambiarla es justo lo que
 * el sistema le pide al usuario, asi que esto es el camino real y no un atajo.
 *
 * La cookie sigue sirviendo: el cambio de clave revoca las OTRAS sesiones y
 * conserva la actual.
 */
export async function entrarYCambiarClave(
  local: LocalListo,
  login: string,
  claveTemporal: string,
): Promise<string> {
  const cookie = await entrar(local, login, claveTemporal);

  const res = await escritura(request(app).post(`${local.base}/auth/change-password`))
    .set('Cookie', cookie)
    .send({ currentPassword: claveTemporal, newPassword: CLAVE });

  expect(res.status, 'cambio de la clave temporal').toBe(200);

  return cookie;
}

/** Activa al Dueno y devuelve la cookie de su sesion. */
export async function activarYEntrar(local: LocalListo): Promise<string> {
  await activar(local);
  return entrar(local);
}

export function extraerCookie(raw: unknown): string | null {
  const headers = Array.isArray(raw) ? (raw as string[]) : [];

  for (const header of headers) {
    if (header.startsWith(`${SESSION_COOKIE_NAME}=`)) {
      return header.split(';')[0] ?? null;
    }
  }

  return null;
}
