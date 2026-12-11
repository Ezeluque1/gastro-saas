import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { expect } from 'vitest';

import { createApp } from '../../../app.js';
import { hashPassword } from '../../../shared/crypto/index.js';
import { withTenant } from '../../../shared/db/index.js';
import { SESSION_COOKIE_NAME } from '../../auth/index.js';
import { platformModule } from '../../platform/index.js';
import { createTenantSchema } from '../index.js';

/**
 * Lo compartido por las pruebas del modulo `tenants`.
 *
 * Es parecido a los helpers de `users`, y esta duplicado a proposito: la regla
 * de capas no deja que las pruebas de un modulo importen las piezas internas de
 * otro, y compartir helpers de prueba entre modulos ataria los dos escenarios.
 */

export const CLAVE = 'una-clave-decente-2026';

/** La aplicacion real, con todos sus middlewares y modulos. */
export const app = createApp();

export interface LocalListo {
  readonly slug: string;
  readonly tenantId: string;
  readonly ownerUserId: string;
  readonly activationToken: string;
  readonly base: string;
}

export async function nuevoLocal(): Promise<LocalListo> {
  const input = createTenantSchema.parse({
    name: 'Rotiseria de prueba',
    slug: `suc-${randomUUID().slice(0, 8)}`,
    ownerName: 'Ana Perez',
    ownerEmail: `ana-${randomUUID().slice(0, 8)}@ejemplo.com`,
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

export function extraerCookie(raw: unknown): string | null {
  const headers = Array.isArray(raw) ? (raw as string[]) : [];

  for (const header of headers) {
    if (header.startsWith(`${SESSION_COOKIE_NAME}=`)) {
      return header.split(';')[0] ?? null;
    }
  }

  return null;
}

export async function entrar(local: LocalListo, login = 'dueno'): Promise<string> {
  const res = await escritura(request(app).post(`${local.base}/auth/login`)).send({
    login,
    password: CLAVE,
  });

  expect(res.status, `login de ${login}`).toBe(200);

  const cookie = extraerCookie(res.headers['set-cookie']);
  expect(cookie, 'cookie de sesion').not.toBeNull();

  return cookie!;
}

/** Activa al Dueno y devuelve la cookie de su sesion. */
export async function activarYEntrar(local: LocalListo): Promise<string> {
  const res = await escritura(request(app).post(`${local.base}/auth/activate`)).send({
    token: local.activationToken,
    password: CLAVE,
  });

  expect(res.status, 'activacion').toBe(204);

  return entrar(local);
}

/** La primera sucursal, la que crea el alta del local. */
export async function sucursalDe(local: LocalListo): Promise<string> {
  return withTenant(local.tenantId, async (tx) => {
    const branch = await tx.branch.findFirstOrThrow({ select: { id: true } });
    return branch.id;
  });
}

/**
 * Crea un usuario con un rol de la plantilla, directo en la base.
 *
 * Se escribe directo y no por `POST /users` porque aca el usuario es decorado
 * del caso que se prueba —hace falta alguien con alcance de UNA sucursal— y no
 * lo que se esta probando.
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

/** Cambia el estado del local. No hay endpoint: es del panel de plataforma. */
export async function cambiarEstado(local: LocalListo, estado: string): Promise<void> {
  await withTenant(local.tenantId, async (tx) => {
    await tx.$executeRawUnsafe('UPDATE tenants SET status = $1::tenant_status', estado);
  });
}

/** Las entradas de auditoria de una entidad, de la mas nueva a la mas vieja. */
export function auditoria(
  local: LocalListo,
  entity: string,
  entityId: string,
): Promise<{ action: string; before: unknown; after: unknown }[]> {
  return withTenant(local.tenantId, async (tx) =>
    tx.auditLogEntry.findMany({
      where: { entity, entityId },
      orderBy: { createdAt: 'desc' },
      select: { action: true, before: true, after: true },
    }),
  );
}
