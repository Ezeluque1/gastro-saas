import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { expect } from 'vitest';

import { createApp } from '../../../app.js';
import { platformModule } from '../../platform/index.js';
import { createTenantSchema } from '../../tenants/index.js';
import { SESSION_COOKIE_NAME } from '../domain/session.js';

/**
 * Lo compartido por las pruebas de `auth`.
 *
 * El escenario se arma SIEMPRE con `platformModule.service.createTenant`, o sea
 * por el camino real del alta: nada de insertar hashes a mano, que probaria un
 * estado que no existe en produccion.
 */

/** La aplicacion real, con todos sus middlewares. */
export const app = createApp();

export const CLAVE = 'una-clave-decente-2026';

export interface LocalListo {
  readonly slug: string;
  readonly tenantId: string;
  readonly ownerUserId: string;
  readonly activationToken: string;
  readonly base: string;
}

/** Da de alta un local y devuelve lo necesario para operar sobre el. */
export async function nuevoLocal(
  overrides: Record<string, unknown> = {},
): Promise<LocalListo> {
  const input = createTenantSchema.parse({
    name: 'Rotiseria de prueba',
    slug: `auth-${randomUUID().slice(0, 8)}`,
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

/**
 * Las escrituras necesitan pasar la verificacion de origen. Se manda
 * `Sec-Fetch-Site: same-origin`, que es lo que pone un navegador real desde el
 * propio frontend.
 */
export function escritura(req: request.Test): request.Test {
  return req.set('Sec-Fetch-Site', 'same-origin').set('Content-Type', 'application/json');
}

/** Activa la cuenta del Dueno y devuelve la cookie de una sesion abierta. */
export async function activarYEntrar(local: LocalListo): Promise<string> {
  await activar(local);

  return entrar(local, CLAVE);
}

/** Solo activa la cuenta del Dueno. */
export async function activar(local: LocalListo, password = CLAVE): Promise<void> {
  const activacion = await escritura(
    request(app).post(`${local.base}/auth/activate`),
  ).send({
    token: local.activationToken,
    password,
  });

  expect(activacion.status, 'activacion').toBe(204);
}

/** Abre una sesion del Dueno y devuelve su cookie. */
export async function entrar(
  local: LocalListo,
  password = CLAVE,
  login = 'dueno',
): Promise<string> {
  const res = await escritura(request(app).post(`${local.base}/auth/login`)).send({
    login,
    password,
  });

  expect(res.status, 'login').toBe(200);

  const cookie = extraerCookie(res.headers['set-cookie']);
  expect(cookie, 'cookie de sesion').not.toBeNull();

  return cookie!;
}

export function setCookieHeaders(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw as string[];
  if (typeof raw === 'string') return [raw];
  return [];
}

/** Devuelve `nombre=valor` listo para mandar en `Cookie`. */
export function extraerCookie(raw: unknown): string | null {
  for (const header of setCookieHeaders(raw)) {
    if (header.startsWith(`${SESSION_COOKIE_NAME}=`)) {
      return header.split(';')[0] ?? null;
    }
  }
  return null;
}
