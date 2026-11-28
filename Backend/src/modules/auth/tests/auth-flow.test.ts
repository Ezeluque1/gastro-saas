import { randomUUID } from 'node:crypto';

import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../../app.js';
import { disconnectDatabase, withTenant } from '../../../shared/db/index.js';
import { platformModule } from '../../platform/index.js';
import { createTenantSchema } from '../../tenants/index.js';
import { ALL_PERMISSIONS } from '../../users/index.js';
import { SESSION_COOKIE_NAME } from '../domain/session.js';

/**
 * El recorrido completo de autenticacion, contra PostgreSQL real y por HTTP.
 *
 * Es el entregable de la Fase 1 que define el plan: "se da de alta un local de
 * prueba con el script, el Dueno activa su cuenta, inicia sesion y consulta
 * /me".
 *
 * El escenario se arma con `platformModule.createTenant`, o sea por el camino
 * real del alta: nada de insertar hashes a mano, que probaria un estado que no
 * existe en produccion.
 *
 * docs/Backend: "Autenticacion", "Proteccion CSRF" y "Endpoints por modulo".
 */

let app: Express;

beforeAll(() => {
  app = createApp();
});

afterAll(async () => {
  await disconnectDatabase();
});

const CLAVE = 'una-clave-decente-2026';

interface LocalListo {
  readonly slug: string;
  readonly tenantId: string;
  readonly ownerUserId: string;
  readonly activationToken: string;
  readonly base: string;
}

/** Da de alta un local y devuelve lo necesario para operar sobre el. */
async function nuevoLocal(overrides: Record<string, unknown> = {}): Promise<LocalListo> {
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
function escritura(req: request.Test): request.Test {
  return req.set('Sec-Fetch-Site', 'same-origin').set('Content-Type', 'application/json');
}

/** Activa la cuenta del Dueno y devuelve la cookie de una sesion abierta. */
async function activarYEntrar(local: LocalListo): Promise<string> {
  const activacion = await escritura(
    request(app).post(`${local.base}/auth/activate`),
  ).send({
    token: local.activationToken,
    password: CLAVE,
  });
  expect(activacion.status, 'activacion').toBe(204);

  const login = await escritura(request(app).post(`${local.base}/auth/login`)).send({
    login: 'dueno',
    password: CLAVE,
  });
  expect(login.status, 'login').toBe(200);

  const cookie = extraerCookie(login.headers['set-cookie']);
  expect(cookie, 'cookie de sesion').not.toBeNull();

  return cookie!;
}

function setCookieHeaders(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw as string[];
  if (typeof raw === 'string') return [raw];
  return [];
}

/** Devuelve `nombre=valor` listo para mandar en `Cookie`. */
function extraerCookie(raw: unknown): string | null {
  for (const header of setCookieHeaders(raw)) {
    if (header.startsWith(`${SESSION_COOKIE_NAME}=`)) {
      return header.split(';')[0] ?? null;
    }
  }
  return null;
}

describe('el recorrido completo', () => {
  it('el Dueno activa, entra y /me devuelve sus permisos', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const me = await request(app).get(`${local.base}/auth/me`).set('Cookie', cookie);

    expect(me.status).toBe(200);
    expect(me.body.user.login).toBe('dueno');
    expect(me.body.tenant.slug).toBe(local.slug);
    expect(me.body.tenant.status).toBe('pilot');
    expect(me.body.tenant.timezone).toBe('America/Argentina/Buenos_Aires');
    expect(me.body.tenant.businessDayCutoff).toBe('05:00');
    expect(me.body.permissions.isOwner).toBe(true);
    expect(me.body.user.emailVerified).toBe(true);
    expect(me.headers['cache-control']).toBe('no-store');
  });

  it('el Dueno tiene TODOS los permisos, sin filas en role_permissions', async () => {
    // Se calculan en el codigo a partir de template_key: asi un permiso nuevo
    // del catalogo le llega solo, sin migrar datos.
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const me = await request(app).get(`${local.base}/auth/me`).set('Cookie', cookie);

    expect([...me.body.permissions.tenantWide].sort()).toEqual(
      [...ALL_PERMISSIONS].sort(),
    );

    const filas = await withTenant(local.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<{ n: bigint }[]>`
        SELECT count(*)::bigint AS n
        FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
        WHERE r.template_key = 'owner'
      `;
      return Number(rows[0]?.n ?? 0n);
    });

    expect(filas).toBe(0);
  });

  it('el Dueno queda con alcance sobre todas las sucursales', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const me = await request(app).get(`${local.base}/auth/me`).set('Cookie', cookie);

    // branchId nulo significa "todas".
    expect(me.body.branches).toHaveLength(1);
    expect(me.body.branches[0].id).toBeNull();
    expect(me.body.permissions.byBranch).toEqual({});
  });
});

describe('activacion', () => {
  it('el token sirve una sola vez', async () => {
    // Un link filtrado o reenviado no puede valer dos veces.
    const local = await nuevoLocal();

    const primera = await escritura(
      request(app).post(`${local.base}/auth/activate`),
    ).send({ token: local.activationToken, password: CLAVE });
    expect(primera.status).toBe(204);

    const segunda = await escritura(
      request(app).post(`${local.base}/auth/activate`),
    ).send({ token: local.activationToken, password: 'otra-clave-decente' });

    expect(segunda.status).toBe(400);
    expect(segunda.body.code).toBe('validation_error');
  });

  it('un token inventado da el mismo error que uno ya usado', async () => {
    // No se distingue: distinguirlo confirmaria que el link era real.
    const local = await nuevoLocal();

    const usado = await escritura(request(app).post(`${local.base}/auth/activate`)).send({
      token: local.activationToken,
      password: CLAVE,
    });
    expect(usado.status).toBe(204);

    const reusado = await escritura(
      request(app).post(`${local.base}/auth/activate`),
    ).send({ token: local.activationToken, password: CLAVE });

    const inventado = await escritura(
      request(app).post(`${local.base}/auth/activate`),
    ).send({ token: 'token-que-no-existe', password: CLAVE });

    expect(inventado.status).toBe(reusado.status);
    expect(inventado.body.detail).toBe(reusado.body.detail);
    expect(inventado.body.errors).toEqual(reusado.body.errors);
  });

  it('el token de un local no sirve en otro', async () => {
    const a = await nuevoLocal();
    const b = await nuevoLocal();

    const cruzado = await escritura(request(app).post(`${b.base}/auth/activate`)).send({
      token: a.activationToken,
      password: CLAVE,
    });

    expect(cruzado.status).toBe(400);

    // Y el Dueno de A sigue sin clave: nadie lo activo.
    const login = await escritura(request(app).post(`${a.base}/auth/login`)).send({
      login: 'dueno',
      password: CLAVE,
    });
    expect(login.status).toBe(401);
  });

  it('rechaza una clave que no cumple la politica', async () => {
    const local = await nuevoLocal();

    for (const password of ['corta', 'password', '        ']) {
      const res = await escritura(request(app).post(`${local.base}/auth/activate`)).send({
        token: local.activationToken,
        password,
      });

      expect(res.status, `clave "${password}"`).toBe(400);
      expect(res.body.errors[0].pointer).toBe('/password');
    }
  });
});

describe('login', () => {
  it('la clave correcta entra y la incorrecta no', async () => {
    // La asercion mas basica de un login. Tiene su propia prueba porque es la
    // que se rompe si alguien toca la verificacion de clave.
    const local = await nuevoLocal();

    await escritura(request(app).post(`${local.base}/auth/activate`)).send({
      token: local.activationToken,
      password: CLAVE,
    });

    const buena = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'dueno',
      password: CLAVE,
    });
    expect(buena.status).toBe(200);

    const mala = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'dueno',
      password: `${CLAVE}-incorrecta`,
    });
    expect(mala.status).toBe(401);
    expect(mala.body.code).toBe('invalid_credentials');
    // Y no fija ninguna cookie.
    expect(extraerCookie(mala.headers['set-cookie'])).toBeNull();
  });

  it('local inexistente, usuario inexistente y clave incorrecta dan lo mismo', async () => {
    // Es lo que evita enumerar locales y cuentas. El local inexistente da 404
    // por la ruta; lo que tiene que ser identico son los dos casos de
    // credenciales.
    const local = await nuevoLocal();
    await activarYEntrar(local);

    const usuarioInexistente = await escritura(
      request(app).post(`${local.base}/auth/login`),
    ).send({ login: 'no-existe', password: CLAVE });

    const claveIncorrecta = await escritura(
      request(app).post(`${local.base}/auth/login`),
    ).send({ login: 'dueno', password: 'otra-clave-decente' });

    expect(usuarioInexistente.status).toBe(401);
    expect(claveIncorrecta.status).toBe(401);
    expect(usuarioInexistente.body.code).toBe('invalid_credentials');
    expect(usuarioInexistente.body.code).toBe(claveIncorrecta.body.code);
    expect(usuarioInexistente.body.detail).toBe(claveIncorrecta.body.detail);
  });

  it('una cuenta sin activar da el mismo error que una clave incorrecta', async () => {
    const local = await nuevoLocal();

    const sinActivar = await escritura(
      request(app).post(`${local.base}/auth/login`),
    ).send({
      login: 'dueno',
      password: CLAVE,
    });

    expect(sinActivar.status).toBe(401);
    expect(sinActivar.body.code).toBe('invalid_credentials');
  });

  it('un slug que no existe da 404 y no revela nada', async () => {
    const res = await escritura(
      request(app).post(`/l/no-existe-${randomUUID().slice(0, 8)}/api/v1/auth/login`),
    ).send({ login: 'dueno', password: CLAVE });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('not_found');
  });

  it('cada login emite un token distinto', async () => {
    // Defensa contra fijacion de sesion: nunca se reutiliza un token anterior.
    const local = await nuevoLocal();
    const primera = await activarYEntrar(local);

    const segundoLogin = await escritura(
      request(app).post(`${local.base}/auth/login`),
    ).send({ login: 'dueno', password: CLAVE });

    const segunda = extraerCookie(segundoLogin.headers['set-cookie']);

    expect(segunda).not.toBeNull();
    expect(segunda).not.toBe(primera);

    // Y las dos sirven: no se invalida la anterior al entrar de nuevo.
    for (const cookie of [primera, segunda!]) {
      const me = await request(app).get(`${local.base}/auth/me`).set('Cookie', cookie);
      expect(me.status).toBe(200);
    }
  });

  it('en la base queda el hash del token, nunca el token', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const token = cookie.split('=')[1] ?? '';

    expect(token.length).toBeGreaterThan(20);

    const hashes = await withTenant(local.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<{ token_hash: string }[]>`
        SELECT token_hash FROM user_sessions
      `;
      return rows.map((r) => r.token_hash);
    });

    expect(hashes).toHaveLength(1);
    expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(hashes[0]).not.toContain(token);
  });

  it('la cookie es HttpOnly, Secure, SameSite=Strict y con el path del local', async () => {
    const local = await nuevoLocal();

    await escritura(request(app).post(`${local.base}/auth/activate`)).send({
      token: local.activationToken,
      password: CLAVE,
    });

    const login = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'dueno',
      password: CLAVE,
    });

    const header = setCookieHeaders(login.headers['set-cookie']).find((h) =>
      h.startsWith(`${SESSION_COOKIE_NAME}=`),
    );

    expect(header).toBeDefined();
    expect(header).toContain('HttpOnly');
    expect(header).toContain('Secure');
    expect(header).toContain('SameSite=Strict');
    // El path del local es lo que evita que se mezclen sesiones entre locales.
    expect(header).toContain(`Path=/l/${local.slug}`);
    // Sin Domain: queda atada al host exacto.
    expect(header).not.toContain('Domain=');
  });
});

describe('sesion', () => {
  it('sin cookie da 401', async () => {
    const local = await nuevoLocal();

    const res = await request(app).get(`${local.base}/auth/me`);

    expect(res.status).toBe(401);
    expect(res.body.code).toBe('unauthenticated');
  });

  it('un token inventado da 401', async () => {
    const local = await nuevoLocal();

    const res = await request(app)
      .get(`${local.base}/auth/me`)
      .set('Cookie', `${SESSION_COOKIE_NAME}=token-inventado`);

    expect(res.status).toBe(401);
  });

  it('un token valido de OTRO local da 401 y no 200', async () => {
    // La decision de diseno: la sesion se busca dentro de la transaccion del
    // local de la URL, asi que un token ajeno no aparece. Responde igual que un
    // token inventado, sin forma de averiguar que sirve en otro lado.
    const a = await nuevoLocal();
    const b = await nuevoLocal();

    const cookieDeA = await activarYEntrar(a);
    await activarYEntrar(b);

    const cruzado = await request(app).get(`${b.base}/auth/me`).set('Cookie', cookieDeA);

    expect(cruzado.status).toBe(401);
    expect(cruzado.body.code).toBe('unauthenticated');

    // Y en su propio local sigue sirviendo.
    const propio = await request(app).get(`${a.base}/auth/me`).set('Cookie', cookieDeA);
    expect(propio.status).toBe(200);
  });

  it('una sesion revocada deja de servir de inmediato', async () => {
    // Sin cache de validacion: revocar tiene que tener efecto ya, porque se usa
    // para dar de baja a alguien o suspender un local.
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    expect(
      (await request(app).get(`${local.base}/auth/me`).set('Cookie', cookie)).status,
    ).toBe(200);

    await withTenant(local.tenantId, async (tx) => {
      await tx.$executeRaw`UPDATE user_sessions SET revoked_at = now()`;
    });

    const despues = await request(app).get(`${local.base}/auth/me`).set('Cookie', cookie);

    expect(despues.status).toBe(401);
  });

  it('una sesion vencida deja de servir', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    await withTenant(local.tenantId, async (tx) => {
      await tx.$executeRaw`UPDATE user_sessions SET expires_at = now() - interval '1 second'`;
    });

    const res = await request(app).get(`${local.base}/auth/me`).set('Cookie', cookie);

    expect(res.status).toBe(401);
  });

  it('logout revoca la sesion y borra la cookie', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const logout = await escritura(
      request(app).post(`${local.base}/auth/logout`).set('Cookie', cookie),
    ).send();

    expect(logout.status).toBe(204);

    // El borrado tiene que usar el MISMO path, o el navegador lo ignora.
    const borrado = setCookieHeaders(logout.headers['set-cookie']).find((h) =>
      h.startsWith(`${SESSION_COOKIE_NAME}=`),
    );
    expect(borrado).toContain(`Path=/l/${local.slug}`);

    // Y la cookie vieja ya no sirve.
    const despues = await request(app).get(`${local.base}/auth/me`).set('Cookie', cookie);
    expect(despues.status).toBe(401);
  });
});

describe('CSRF', () => {
  it('una escritura sin Sec-Fetch-Site ni Origin se rechaza', async () => {
    const local = await nuevoLocal();

    const res = await request(app)
      .post(`${local.base}/auth/login`)
      .set('Content-Type', 'application/json')
      .send({ login: 'dueno', password: CLAVE });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('csrf_rejected');
  });

  it('rechaza Sec-Fetch-Site cross-site y same-site', async () => {
    const local = await nuevoLocal();

    for (const site of ['cross-site', 'same-site', 'none']) {
      const res = await request(app)
        .post(`${local.base}/auth/login`)
        .set('Sec-Fetch-Site', site)
        .set('Content-Type', 'application/json')
        .send({ login: 'dueno', password: CLAVE });

      expect(res.status, `Sec-Fetch-Site: ${site}`).toBe(403);
      expect(res.body.code).toBe('csrf_rejected');
    }
  });

  it('acepta un Origin que coincide y rechaza uno parecido', async () => {
    const local = await nuevoLocal();

    const ajeno = await request(app)
      .post(`${local.base}/auth/login`)
      .set('Origin', 'http://localhost:3000.otro.com')
      .set('Content-Type', 'application/json')
      .send({ login: 'dueno', password: CLAVE });

    // La comparacion es exacta sobre el origen completo: un sufijo no pasa.
    expect(ajeno.status).toBe(403);

    const propio = await request(app)
      .post(`${local.base}/auth/login`)
      .set('Origin', 'http://localhost:3000')
      .set('Content-Type', 'application/json')
      .send({ login: 'dueno', password: 'incorrecta' });

    // Pasa el CSRF y llega al login, que la rechaza por credenciales.
    expect(propio.status).toBe(401);
  });

  it('un GET no necesita verificacion de origen', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await request(app).get(`${local.base}/auth/me`).set('Cookie', cookie);

    expect(res.status).toBe(200);
  });
});

describe('estado del local', () => {
  it('un local cancelado no deja entrar a nadie', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);

    await withTenant(local.tenantId, async (tx) => {
      await tx.$executeRaw`UPDATE tenants SET status = 'cancelled'`;
    });

    const res = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'dueno',
      password: CLAVE,
    });

    // Mismo error de siempre: que el local este cancelado no es informacion
    // que haya que dar en el login.
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('invalid_credentials');
  });

  it('un local suspendido si deja entrar, para poder leer y exportar', async () => {
    const local = await nuevoLocal();

    await escritura(request(app).post(`${local.base}/auth/activate`)).send({
      token: local.activationToken,
      password: CLAVE,
    });

    await withTenant(local.tenantId, async (tx) => {
      await tx.$executeRaw`UPDATE tenants SET status = 'suspended'`;
    });

    const login = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'dueno',
      password: CLAVE,
    });

    expect(login.status).toBe(200);

    const cookie = extraerCookie(login.headers['set-cookie']);
    const me = await request(app).get(`${local.base}/auth/me`).set('Cookie', cookie!);

    // Y /me lo informa, para que el frontend muestre el aviso.
    expect(me.status).toBe(200);
    expect(me.body.tenant.status).toBe('suspended');
  });
});
