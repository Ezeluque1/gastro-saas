import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { disconnectDatabase, withTenant } from '../../../shared/db/index.js';
import type { Tx } from '../../../shared/db/index.js';
import { AuthService } from '../application/auth.service.js';
import type { AuthCrypto } from '../application/auth.service.js';
import type {
  SessionRepository,
  UserForPasswordChange,
} from '../domain/session.repository.js';

import { CLAVE, activarYEntrar, app, entrar, escritura, nuevoLocal } from './helpers.js';

/**
 * `POST /auth/change-password`, por HTTP y contra PostgreSQL real.
 *
 * Lo que tiene que quedar demostrado:
 *
 *  - pide la clave actual, para cualquier rol: una sesion robada no alcanza
 *    para quedarse con la cuenta;
 *  - cierra las DEMAS sesiones y conserva la actual;
 *  - cierra el ciclo de la clave temporal (`must_change_password` y
 *    `password_expires_at`).
 *
 * docs/Backend: "Recuperacion de contrasena y cierre de sesiones" (Seguridad).
 */

afterAll(async () => {
  await disconnectDatabase();
});

const NUEVA = 'otra-clave-bastante-mejor';

function cambiar(
  base: string,
  cookie: string,
  body: Record<string, unknown>,
): request.Test {
  return escritura(request(app).post(`${base}/auth/change-password`))
    .set('Cookie', cookie)
    .send(body);
}

describe('cambio de clave', () => {
  it('con la clave actual correcta, la nueva sirve y la vieja no', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await cambiar(local.base, cookie, {
      currentPassword: CLAVE,
      newPassword: NUEVA,
    });

    expect(res.status).toBe(200);

    // La vieja deja de servir en el acto.
    const conVieja = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'dueno',
      password: CLAVE,
    });
    expect(conVieja.status, 'login con la clave vieja').toBe(401);

    // Y la nueva entra. `entrar` ya afirma el 200 y que venga la cookie.
    await entrar(local, NUEVA);
  });

  it('sin la clave actual correcta no cambia nada', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await cambiar(local.base, cookie, {
      currentPassword: 'esta-no-es-la-clave',
      newPassword: NUEVA,
    });

    // 400 de campo y no 401: el usuario ya tiene sesion valida, y un 401 lo
    // mandaria de vuelta al login en el medio del cambio.
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
    expect(res.body.errors[0].pointer).toBe('/currentPassword');

    // La clave original sigue siendo la que vale.
    await entrar(local, CLAVE);
  });

  it('rechaza repetir la misma clave', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await cambiar(local.base, cookie, {
      currentPassword: CLAVE,
      newPassword: CLAVE,
    });

    expect(res.status).toBe(400);
    expect(res.body.errors[0].code).toBe('same_password');
  });

  it('rechaza una clave nueva que no cumple la politica', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await cambiar(local.base, cookie, {
      currentPassword: CLAVE,
      newPassword: 'corta',
    });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');

    // La clave original sigue sirviendo.
    await entrar(local, CLAVE);
  });

  it('sin sesion da 401 y no toca la clave', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);

    const res = await escritura(
      request(app).post(`${local.base}/auth/change-password`),
    ).send({ currentPassword: CLAVE, newPassword: NUEVA });

    expect(res.status).toBe(401);

    await entrar(local, CLAVE);
  });
});

describe('cierre de las demas sesiones', () => {
  it('conserva la sesion desde la que se cambio y cierra el resto', async () => {
    const local = await nuevoLocal();
    const primera = await activarYEntrar(local);
    const segunda = await entrar(local);
    const tercera = await entrar(local);

    expect(segunda, 'cada login emite un token distinto').not.toBe(primera);

    const res = await cambiar(local.base, segunda, {
      currentPassword: CLAVE,
      newPassword: NUEVA,
    });

    expect(res.status).toBe(200);
    expect(res.body.revokedSessions, 'se cerraron las otras dos').toBe(2);

    // La que hizo el cambio sigue viva: quien asegura su cuenta no tiene que
    // quedar afuera justo despues de hacerlo.
    const propia = await request(app).get(`${local.base}/auth/me`).set('Cookie', segunda);
    expect(propia.status, 'la sesion que cambio la clave').toBe(200);

    for (const [nombre, cookie] of [
      ['primera', primera],
      ['tercera', tercera],
    ] as const) {
      const otra = await request(app).get(`${local.base}/auth/me`).set('Cookie', cookie);
      expect(otra.status, `la sesion ${nombre}`).toBe(401);
    }
  });

  it('en la base las otras sesiones quedan revocadas, no borradas', async () => {
    const local = await nuevoLocal();
    const primera = await activarYEntrar(local);
    const segunda = await entrar(local);

    await cambiar(local.base, segunda, {
      currentPassword: CLAVE,
      newPassword: NUEVA,
    });

    const sesiones = await withTenant(local.tenantId, async (tx) =>
      tx.userSession.findMany({
        where: { userId: local.ownerUserId },
        select: { revokedAt: true },
      }),
    );

    // Las filas se conservan para el historial y la auditoria.
    expect(sesiones).toHaveLength(2);
    expect(
      sesiones.filter((s) => s.revokedAt === null),
      'queda una viva',
    ).toHaveLength(1);
    expect(primera).not.toBe(segunda);
  });
});

describe('ciclo de la clave temporal', () => {
  it('cambiar la clave apaga must_change_password y el vencimiento', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // Se simula el estado que deja un restablecimiento hecho por el Encargado:
    // clave temporal, con obligacion de cambiarla y con vencimiento. Los
    // endpoints que lo producen son de la Fase 2; la columna ya existe.
    await withTenant(local.tenantId, async (tx) =>
      tx.user.updateMany({
        where: { id: local.ownerUserId },
        data: {
          mustChangePassword: true,
          passwordExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
      }),
    );

    const conFlag = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'dueno',
      password: CLAVE,
    });
    expect(conFlag.status).toBe(200);
    expect(conFlag.body.mustChangePassword, 'el login lo avisa').toBe(true);

    const res = await cambiar(local.base, cookie, {
      currentPassword: CLAVE,
      newPassword: NUEVA,
    });
    expect(res.status).toBe(200);

    const user = await withTenant(local.tenantId, async (tx) =>
      tx.user.findFirstOrThrow({
        where: { id: local.ownerUserId },
        select: { mustChangePassword: true, passwordExpiresAt: true },
      }),
    );

    expect(user.mustChangePassword).toBe(false);
    expect(user.passwordExpiresAt).toBeNull();

    const despues = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'dueno',
      password: NUEVA,
    });
    expect(despues.status).toBe(200);
    expect(despues.body.mustChangePassword).toBe(false);
  });
});

/**
 * El aviso por email se prueba con dobles y no por HTTP: la implementacion que
 * esta cableada hoy solo escribe en el log, asi que por HTTP no hay nada que
 * afirmar. Es justo para esto que el service recibe sus dependencias por
 * constructor.
 */
describe('aviso por email', () => {
  const tx = {} as Tx;

  function servicioCon(user: UserForPasswordChange): AuthService {
    const sessions = {
      findUserById: () => Promise.resolve(user),
      setPassword: () => Promise.resolve(),
      revokeOtherSessionsOf: () => Promise.resolve(0),
    } as unknown as SessionRepository;

    const crypto = {
      verifyPassword: () => Promise.resolve(true),
      hashPassword: () => Promise.resolve('hash-nuevo'),
    } as unknown as AuthCrypto;

    return new AuthService(sessions, {} as never, crypto, {} as never);
  }

  const base: UserForPasswordChange = {
    id: 'u1',
    name: 'Ana',
    passwordHash: 'hash-viejo',
    email: 'ana@ejemplo.com',
    emailVerified: true,
    tenantName: 'Rotiseria Ana',
  };

  it('avisa a la direccion verificada y nombra el local', async () => {
    const result = await servicioCon(base).changePassword(tx, {
      userId: 'u1',
      sessionId: 's1',
      currentPassword: 'vieja',
      newPassword: 'nueva',
    });

    expect(result.notice?.to).toBe('ana@ejemplo.com');
    expect(result.notice?.subject).toContain('Rotiseria Ana');
    // El aviso dice que hacer si el cambio no fue suyo: es la senal que le
    // permite al Dueno darse cuenta de que alguien entro a su cuenta.
    expect(result.notice?.text).toContain('Si no fuiste vos');
  });

  it('no avisa si el email no esta verificado', async () => {
    const result = await servicioCon({ ...base, emailVerified: false }).changePassword(
      tx,
      {
        userId: 'u1',
        sessionId: 's1',
        currentPassword: 'vieja',
        newPassword: 'nueva',
      },
    );

    expect(result.notice).toBeNull();
  });

  it('no avisa si el usuario no tiene email', async () => {
    const result = await servicioCon({
      ...base,
      email: null,
      emailVerified: false,
    }).changePassword(tx, {
      userId: 'u1',
      sessionId: 's1',
      currentPassword: 'vieja',
      newPassword: 'nueva',
    });

    expect(result.notice).toBeNull();
  });
});

describe('CSRF', () => {
  it('un cambio de clave sin Sec-Fetch-Site ni Origin se rechaza', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await request(app)
      .post(`${local.base}/auth/change-password`)
      .set('Cookie', cookie)
      .set('Content-Type', 'application/json')
      .send({ currentPassword: CLAVE, newPassword: NUEVA });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('csrf_rejected');

    // Y la clave no cambio.
    await entrar(local, CLAVE);
  });
});
