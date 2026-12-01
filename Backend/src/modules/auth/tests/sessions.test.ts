import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { disconnectDatabase, withTenant } from '../../../shared/db/index.js';

import {
  CLAVE,
  activar,
  activarYEntrar,
  app,
  entrar,
  escritura,
  extraerCookie,
  type LocalListo,
  nuevoLocal,
} from './helpers.js';

/**
 * `GET /auth/sessions` y `DELETE /auth/sessions/{id}`.
 *
 * Es la pantalla con la que el usuario reconoce sus dispositivos y cierra los
 * que no son suyos. Importa por la sesion larga del repartidor, que vive 30
 * dias en un celular.
 *
 * docs/Backend: "Endpoints por modulo" (Autenticacion y sesion) y
 * "Recuperacion de contrasena y cierre de sesiones".
 */

afterAll(async () => {
  await disconnectDatabase();
});

interface SesionVista {
  readonly id: string;
  readonly device: string | null;
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly current: boolean;
}

async function listar(local: LocalListo, cookie: string): Promise<SesionVista[]> {
  const res = await request(app).get(`${local.base}/auth/sessions`).set('Cookie', cookie);

  expect(res.status, 'listado de sesiones').toBe(200);

  return res.body.data as SesionVista[];
}

function cerrar(local: LocalListo, cookie: string, id: string): request.Test {
  return escritura(request(app).delete(`${local.base}/auth/sessions/${id}`)).set(
    'Cookie',
    cookie,
  );
}

describe('listado de sesiones propias', () => {
  it('devuelve las abiertas y marca cual es la actual', async () => {
    const local = await nuevoLocal();
    const primera = await activarYEntrar(local);
    await entrar(local);
    await entrar(local);

    const sesiones = await listar(local, primera);

    expect(sesiones).toHaveLength(3);
    expect(
      sesiones.filter((s) => s.current),
      'una sola es la actual',
    ).toHaveLength(1);
  });

  it('cada sesion se ve desde si misma como la actual', async () => {
    const local = await nuevoLocal();
    const primera = await activarYEntrar(local);
    const segunda = await entrar(local);

    const desdePrimera = (await listar(local, primera)).find((s) => s.current);
    const desdeSegunda = (await listar(local, segunda)).find((s) => s.current);

    expect(desdePrimera?.id).toBeTypeOf('string');
    expect(desdeSegunda?.id).toBeTypeOf('string');
    // Si `current` se calculara con algo que no sea la sesion de la request
    // (la primera de la lista, la mas reciente), las dos marcarian la misma.
    expect(desdePrimera?.id).not.toBe(desdeSegunda?.id);
  });

  it('current es la sesion de la request, no la primera de la lista', async () => {
    const local = await nuevoLocal();
    const propia = await activarYEntrar(local);
    await entrar(local);

    // En el orden normal la sesion de la request SIEMPRE sale primera, porque
    // validarla le actualiza el ultimo uso. Eso hace que "la primera de la
    // lista" y "la de la request" sean indistinguibles, asi que hay que
    // romperlo: se empuja la OTRA sesion al tope con un ultimo uso futuro.
    const otraId = (await listar(local, propia)).find((s) => !s.current)!.id;

    await withTenant(local.tenantId, async (tx) =>
      tx.userSession.updateMany({
        where: { id: otraId },
        data: { lastUsedAt: new Date(Date.now() + 60 * 60 * 1000) },
      }),
    );

    const sesiones = await listar(local, propia);

    expect(sesiones[0]!.id, 'la otra quedo primera').toBe(otraId);
    expect(sesiones[0]!.current, 'y no es la actual').toBe(false);
    expect(sesiones.find((s) => s.current)?.id).not.toBe(otraId);
  });

  it('trae el dispositivo y el ultimo uso, y nunca el token', async () => {
    const local = await nuevoLocal();
    await activar(local);

    // El dispositivo se guarda al ENTRAR, no al listar: es el user-agent del
    // login. Por eso este login se hace a mano, con una cabecera reconocible.
    const login = await escritura(request(app).post(`${local.base}/auth/login`))
      .set('User-Agent', 'Mozilla/5.0 (una-caja-del-local)')
      .send({ login: 'dueno', password: CLAVE });
    expect(login.status).toBe(200);
    const cookie = extraerCookie(login.headers['set-cookie'])!;

    const res = await request(app)
      .get(`${local.base}/auth/sessions`)
      .set('Cookie', cookie);

    const sesion = (res.body.data as SesionVista[])[0]!;

    expect(sesion.device, 'el user-agent del login').toBe(
      'Mozilla/5.0 (una-caja-del-local)',
    );
    expect(sesion.lastUsedAt, 'cada request deja rastro de uso').not.toBeNull();
    expect(new Date(sesion.expiresAt).getTime()).toBeGreaterThan(Date.now());

    // Con el hash del token se podria hacer pasar por el usuario quien lea esta
    // respuesta. No sale, y tampoco ningun campo que no este declarado.
    expect(Object.keys(sesion).sort()).toEqual([
      'createdAt',
      'current',
      'device',
      'expiresAt',
      'id',
      'lastUsedAt',
    ]);
  });

  it('no lista sesiones revocadas ni vencidas', async () => {
    const local = await nuevoLocal();
    const propia = await activarYEntrar(local);
    const aRevocar = await entrar(local);
    const aVencer = await entrar(local);

    expect(await listar(local, propia)).toHaveLength(3);

    const ids = (await listar(local, propia)).filter((s) => !s.current).map((s) => s.id);
    expect(ids).toHaveLength(2);

    // Una se cierra por el endpoint y la otra se vence a mano, que es lo que
    // pasa con el tiempo.
    expect((await cerrar(local, propia, ids[0]!)).status).toBe(204);

    await withTenant(local.tenantId, async (tx) =>
      tx.userSession.updateMany({
        where: { id: ids[1]! },
        data: { expiresAt: new Date(Date.now() - 1000) },
      }),
    );

    const quedan = await listar(local, propia);

    expect(quedan).toHaveLength(1);
    expect(quedan[0]!.current).toBe(true);
    expect(aRevocar).not.toBe(aVencer);
  });

  it('no lista las sesiones de otro usuario del mismo local', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // Una sesion de otro usuario del MISMO local: RLS no la esconde, asi que lo
    // unico que la mantiene afuera es el filtro por usuario.
    const otro = await withTenant(local.tenantId, async (tx) => {
      const user = await tx.user.create({
        data: { tenantId: local.tenantId, login: 'caja1', name: 'Beto' },
        select: { id: true },
      });

      await tx.userSession.create({
        data: {
          tenantId: local.tenantId,
          userId: user.id,
          tokenHash: `hash-de-prueba-${randomUUID()}`,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
        select: { id: true },
      });

      return user.id;
    });

    const sesiones = await listar(local, cookie);

    expect(sesiones).toHaveLength(1);
    expect(otro).toBeTypeOf('string');
  });

  it('sin sesion da 401', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);

    const res = await request(app).get(`${local.base}/auth/sessions`);

    expect(res.status).toBe(401);
  });
});

describe('cierre de una sesion propia', () => {
  it('la sesion cerrada deja de servir de inmediato', async () => {
    const local = await nuevoLocal();
    const propia = await activarYEntrar(local);
    const otra = await entrar(local);

    const id = (await listar(local, otra)).find((s) => s.current)!.id;

    expect((await cerrar(local, propia, id)).status).toBe(204);

    const res = await request(app).get(`${local.base}/auth/me`).set('Cookie', otra);
    expect(res.status).toBe(401);
  });

  it('se puede cerrar la sesion actual, y entonces la cookie ya no sirve', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const id = (await listar(local, cookie)).find((s) => s.current)!.id;

    expect((await cerrar(local, cookie, id)).status).toBe(204);

    const res = await request(app).get(`${local.base}/auth/me`).set('Cookie', cookie);
    expect(res.status).toBe(401);
  });

  it('la sesion de otro usuario da 404, no 403', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const ajena = await withTenant(local.tenantId, async (tx) => {
      const user = await tx.user.create({
        data: { tenantId: local.tenantId, login: 'caja1', name: 'Beto' },
        select: { id: true },
      });

      const session = await tx.userSession.create({
        data: {
          tenantId: local.tenantId,
          userId: user.id,
          tokenHash: `hash-de-prueba-${randomUUID()}`,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
        select: { id: true },
      });

      return session.id;
    });

    const res = await cerrar(local, cookie, ajena);

    // 404 y no 403: igual que con RLS, no se puede averiguar que sesiones
    // existen. Un 403 confirmaria que el id es real.
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('not_found');

    // Y sigue viva.
    const sigue = await withTenant(local.tenantId, async (tx) =>
      tx.userSession.findFirstOrThrow({
        where: { id: ajena },
        select: { revokedAt: true },
      }),
    );
    expect(sigue.revokedAt).toBeNull();
  });

  it('un id que no existe da el mismo 404 que uno ajeno', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await cerrar(local, cookie, randomUUID());

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('not_found');
  });

  it('cerrar dos veces la misma sesion da 404 la segunda', async () => {
    const local = await nuevoLocal();
    const propia = await activarYEntrar(local);
    const otra = await entrar(local);

    const id = (await listar(local, otra)).find((s) => s.current)!.id;

    expect((await cerrar(local, propia, id)).status).toBe(204);

    // No es idempotente a proposito: una sesion ya cerrada no esta, y eso la
    // hace indistinguible de la de otro usuario. La alternativa (204) seria mas
    // complaciente y confirmaria que el id existio.
    const segunda = await cerrar(local, propia, id);
    expect(segunda.status).toBe(404);
  });

  it('un id que no es UUID se rechaza con 400 y no llega a la base', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await cerrar(local, cookie, 'no-es-un-uuid');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('sin verificacion de origen no se cierra nada', async () => {
    const local = await nuevoLocal();
    const propia = await activarYEntrar(local);
    const otra = await entrar(local);

    const id = (await listar(local, otra)).find((s) => s.current)!.id;

    const res = await request(app)
      .delete(`${local.base}/auth/sessions/${id}`)
      .set('Cookie', propia);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('csrf_rejected');

    // La otra sesion sigue sirviendo.
    const sigue = await request(app).get(`${local.base}/auth/me`).set('Cookie', otra);
    expect(sigue.status).toBe(200);
  });
});

describe('aislamiento entre locales', () => {
  it('no se puede cerrar una sesion de otro local', async () => {
    const unLocal = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    const cookie = await activarYEntrar(unLocal);
    const ajena = await activarYEntrar(otroLocal);

    const id = (await listar(otroLocal, ajena)).find((s) => s.current)!.id;

    const res = await cerrar(unLocal, cookie, id);

    expect(res.status).toBe(404);

    // Y la sesion del otro local sigue funcionando.
    const sigue = await request(app)
      .get(`${otroLocal.base}/auth/me`)
      .set('Cookie', ajena);
    expect(sigue.status).toBe(200);
    expect(CLAVE).toBeTypeOf('string');
  });
});
