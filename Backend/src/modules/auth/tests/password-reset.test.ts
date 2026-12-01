import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import {
  hashPassword,
  verifyAgainstDecoy,
  verifyPassword,
} from '../../../shared/crypto/index.js';
import { disconnectDatabase, withTenant } from '../../../shared/db/index.js';
import type { Tx } from '../../../shared/db/index.js';
import { AuthService } from '../application/auth.service.js';
import type { AuthCrypto } from '../application/auth.service.js';
import { MAX_RESET_ATTEMPTS } from '../domain/password-reset.js';
import type {
  OwnerForReset,
  PasswordResetRepository,
} from '../domain/password-reset.repository.js';
import type { SessionRepository } from '../domain/session.repository.js';

import {
  CLAVE,
  activarYEntrar,
  app,
  entrar,
  escritura,
  type LocalListo,
  nuevoLocal,
} from './helpers.js';

/**
 * `POST /auth/password-reset/request` y `/confirm`, por HTTP y contra
 * PostgreSQL real.
 *
 * **Como se consigue el codigo.** No se puede leer de la respuesta (no sale) ni
 * de la base (esta hasheado con argon2id). Asi que el canje se prueba emitiendo
 * el codigo por el repositorio con un valor conocido, que es exactamente la
 * fila que deja el pedido real. Lo que el pedido hace con ese codigo —
 * guardarlo hasheado, con vencimiento, invalidando los anteriores — se verifica
 * aparte, sobre la fila. Y que el codigo llegue al email se prueba con dobles,
 * mas abajo.
 *
 * docs/Backend: "Recuperacion de contrasena y cierre de sesiones".
 */

afterAll(async () => {
  await disconnectDatabase();
});

const NUEVA = 'otra-clave-bastante-mejor';

/** El email del Dueno del local, tal como lo dio de alta `nuevoLocal`. */
async function emailDelDueno(local: LocalListo): Promise<string> {
  const user = await withTenant(local.tenantId, async (tx) =>
    tx.user.findFirstOrThrow({
      where: { id: local.ownerUserId },
      select: { email: true },
    }),
  );

  if (user.email === null) throw new Error('el Dueno no tiene email');

  return user.email;
}

function pedir(local: LocalListo, email: string): request.Test {
  return escritura(request(app).post(`${local.base}/auth/password-reset/request`)).send({
    email,
  });
}

function canjear(local: LocalListo, body: Record<string, unknown>): request.Test {
  return escritura(request(app).post(`${local.base}/auth/password-reset/confirm`)).send(
    body,
  );
}

/**
 * Emite un codigo conocido, igual que lo haria el pedido real.
 *
 * `overrides` permite armar los estados que el flujo normal no deja alcanzar en
 * una prueba: un codigo vencido, uno con los intentos agotados.
 */
async function emitirCodigo(
  local: LocalListo,
  code: string,
  overrides: { expiresAt?: Date; attempts?: number; usedAt?: Date } = {},
): Promise<string> {
  const codeHash = await hashPassword(code);

  return withTenant(local.tenantId, async (tx) => {
    await tx.passwordResetCode.updateMany({
      where: { userId: local.ownerUserId, usedAt: null },
      data: { usedAt: new Date() },
    });

    const row = await tx.passwordResetCode.create({
      data: {
        tenantId: local.tenantId,
        userId: local.ownerUserId,
        codeHash,
        expiresAt: overrides.expiresAt ?? new Date(Date.now() + 10 * 60 * 1000),
        ...(overrides.attempts === undefined ? {} : { attempts: overrides.attempts }),
        ...(overrides.usedAt === undefined ? {} : { usedAt: overrides.usedAt }),
      },
      select: { id: true },
    });

    return row.id;
  });
}

async function leerCodigos(local: LocalListo) {
  return withTenant(local.tenantId, async (tx) =>
    tx.passwordResetCode.findMany({
      where: { userId: local.ownerUserId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, codeHash: true, expiresAt: true, usedAt: true, attempts: true },
    }),
  );
}

describe('pedido del codigo', () => {
  it('responde lo mismo exista o no la cuenta', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);

    const existe = await pedir(local, await emailDelDueno(local));
    const noExiste = await pedir(local, 'nadie-con-este-email@ejemplo.com');

    expect(existe.status).toBe(202);
    expect(noExiste.status).toBe(202);
    // Mismo cuerpo, byte por byte salvo el requestId (que no va en este cuerpo).
    expect(noExiste.body).toEqual(existe.body);
  });

  it('guarda el codigo hasheado, con vencimiento y sin usar', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);

    const antes = Date.now();
    expect((await pedir(local, await emailDelDueno(local))).status).toBe(202);

    const codigos = await leerCodigos(local);
    expect(codigos).toHaveLength(1);

    const codigo = codigos[0]!;
    expect(codigo.usedAt).toBeNull();
    expect(codigo.attempts).toBe(0);
    // argon2id, no el codigo en claro ni un SHA-256.
    expect(codigo.codeHash).toMatch(/^\$argon2id\$/);
    // Diez minutos de vida. Se deja margen por el tiempo de la request.
    const vida = codigo.expiresAt.getTime() - antes;
    expect(vida).toBeGreaterThan(9 * 60 * 1000);
    expect(vida).toBeLessThanOrEqual(10 * 60 * 1000 + 5_000);
  });

  it('un pedido nuevo invalida el anterior', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const email = await emailDelDueno(local);

    await pedir(local, email);
    await pedir(local, email);

    const codigos = await leerCodigos(local);

    expect(codigos).toHaveLength(2);
    // Si el anterior siguiera sirviendo, pedir codigos nuevos agrandaria el
    // conjunto de valores aceptados en vez de renovarlo.
    expect(codigos[0]!.usedAt, 'el primero quedo invalidado').not.toBeNull();
    expect(codigos[1]!.usedAt, 'el ultimo es el que sirve').toBeNull();
  });

  it('no emite codigo para un usuario que no es Dueno, aunque tenga email verificado', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);

    // Un Recepcionista con email verificado: cumple TODO menos el rol. Es el
    // caso que distingue "limitado a los Duenos" de "limitado a quien tenga
    // email verificado", y el documento pide lo primero: a los demas roles los
    // restablece su Encargado o el Dueno, sin email de por medio.
    const cajero = await withTenant(local.tenantId, async (tx) => {
      const rol = await tx.role.findFirstOrThrow({
        where: { templateKey: 'cashier' },
        select: { id: true },
      });

      const user = await tx.user.create({
        data: {
          tenantId: local.tenantId,
          login: 'caja1',
          name: 'Beto',
          email: 'beto@ejemplo.com',
          emailVerifiedAt: new Date(),
          passwordHash: await hashPassword(CLAVE),
        },
        select: { id: true },
      });

      await tx.userBranchRole.create({
        data: { tenantId: local.tenantId, userId: user.id, roleId: rol.id },
        select: { id: true },
      });

      return user.id;
    });

    expect((await pedir(local, 'beto@ejemplo.com')).status).toBe(202);

    const codigos = await withTenant(local.tenantId, async (tx) =>
      tx.passwordResetCode.findMany({ where: { userId: cajero } }),
    );
    expect(codigos).toHaveLength(0);
  });

  it('no emite codigo si el email no esta verificado todavia', async () => {
    const local = await nuevoLocal();
    // Sin activar: el email se verifica con el link de activacion, asi que
    // todavia no esta verificado.
    const email = await emailDelDueno(local);

    expect((await pedir(local, email)).status).toBe(202);
    expect(await leerCodigos(local)).toHaveLength(0);
  });

  it('el email de otro local no sirve en este', async () => {
    const unLocal = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    await activarYEntrar(unLocal);
    await activarYEntrar(otroLocal);

    // Se pide el codigo del Dueno de `otroLocal`, pero por la ruta de `unLocal`.
    const res = await pedir(unLocal, await emailDelDueno(otroLocal));

    expect(res.status).toBe(202);
    // RLS no deja ver al usuario del otro local, asi que no se emite nada.
    expect(await leerCodigos(unLocal)).toHaveLength(0);
    expect(await leerCodigos(otroLocal)).toHaveLength(0);
  });

  it('acepta el email con otra caja de mayusculas', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const email = await emailDelDueno(local);

    // El indice unico de la base esta sobre lower(email): es la misma cuenta.
    expect((await pedir(local, email.toUpperCase())).status).toBe(202);

    expect(await leerCodigos(local)).toHaveLength(1);
  });

  it('rechaza un email con forma invalida', async () => {
    const local = await nuevoLocal();

    const res = await pedir(local, 'no-es-un-email');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });
});

describe('canje del codigo', () => {
  it('con el codigo correcto la clave nueva sirve y la vieja no', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const email = await emailDelDueno(local);
    await emitirCodigo(local, '123456');

    const res = await canjear(local, { email, code: '123456', newPassword: NUEVA });

    expect(res.status).toBe(204);

    const conVieja = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'dueno',
      password: CLAVE,
    });
    expect(conVieja.status, 'la clave vieja').toBe(401);

    await entrar(local, NUEVA);
  });

  it('el codigo sirve una sola vez', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const email = await emailDelDueno(local);
    await emitirCodigo(local, '123456');

    expect(
      (await canjear(local, { email, code: '123456', newPassword: NUEVA })).status,
    ).toBe(204);

    const segundo = await canjear(local, {
      email,
      code: '123456',
      newPassword: 'una-tercera-clave-mas',
    });

    expect(segundo.status).toBe(400);
    expect(segundo.body.errors[0].code).toBe('invalid_reset_code');

    // La clave quedo en la del primer canje.
    await entrar(local, NUEVA);
  });

  it('dos canjes simultaneos con el mismo codigo: solo uno pasa', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const email = await emailDelDueno(local);
    await emitirCodigo(local, '123456');

    // Esto es lo que protege la condicion `usedAt: null` del update que consume
    // el codigo. En secuencia no se nota, porque la verificacion de "todavia
    // sirve" ya rechaza un codigo usado; el agujero esta cuando los dos canjes
    // pasan esa verificacion antes de que cualquiera de los dos escriba.
    const [uno, dos] = await Promise.all([
      canjear(local, { email, code: '123456', newPassword: NUEVA }),
      canjear(local, { email, code: '123456', newPassword: 'una-clave-del-atacante' }),
    ]);

    const estados = [uno.status, dos.status].sort((a, b) => a - b);
    expect(estados, 'uno pasa y el otro no').toEqual([204, 400]);

    // Y la clave quedo en la del canje que gano, nunca en las dos.
    const ganadora = uno.status === 204 ? NUEVA : 'una-clave-del-atacante';
    await entrar(local, ganadora);
  });

  it('revoca TODAS las sesiones, incluida la que estuviera abierta', async () => {
    const local = await nuevoLocal();
    const abierta = await activarYEntrar(local);
    const email = await emailDelDueno(local);
    await emitirCodigo(local, '123456');

    expect(
      (await canjear(local, { email, code: '123456', newPassword: NUEVA })).status,
    ).toBe(204);

    // A diferencia del cambio de clave, aca no hay sesion que conservar: si hay
    // una abierta, es sospechosa.
    const res = await request(app).get(`${local.base}/auth/me`).set('Cookie', abierta);
    expect(res.status).toBe(401);
  });

  it('apaga must_change_password y el vencimiento de la clave', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const email = await emailDelDueno(local);

    await withTenant(local.tenantId, async (tx) =>
      tx.user.updateMany({
        where: { id: local.ownerUserId },
        data: {
          mustChangePassword: true,
          passwordExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      }),
    );

    await emitirCodigo(local, '123456');
    expect(
      (await canjear(local, { email, code: '123456', newPassword: NUEVA })).status,
    ).toBe(204);

    const user = await withTenant(local.tenantId, async (tx) =>
      tx.user.findFirstOrThrow({
        where: { id: local.ownerUserId },
        select: { mustChangePassword: true, passwordExpiresAt: true },
      }),
    );

    expect(user.mustChangePassword).toBe(false);
    expect(user.passwordExpiresAt).toBeNull();
  });
});

describe('todos los fallos del canje dan el mismo error', () => {
  /**
   * Cada distincion entre "vencido", "agotado", "ya usado" e "inexistente"
   * seria una confirmacion de que la cuenta existe. La prueba compara las
   * respuestas entre si, no contra un texto, asi que si alguna se vuelve mas
   * especifica el caso falla.
   */
  it('vencido, agotado, usado, incorrecto y email inexistente son indistinguibles', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const email = await emailDelDueno(local);

    const respuestas: { caso: string; body: unknown; status: number }[] = [];

    await emitirCodigo(local, '111111', {
      expiresAt: new Date(Date.now() - 1000),
    });
    let res = await canjear(local, { email, code: '111111', newPassword: NUEVA });
    respuestas.push({ caso: 'vencido', status: res.status, body: res.body });

    await emitirCodigo(local, '222222', { attempts: MAX_RESET_ATTEMPTS });
    res = await canjear(local, { email, code: '222222', newPassword: NUEVA });
    respuestas.push({ caso: 'agotado', status: res.status, body: res.body });

    await emitirCodigo(local, '333333', { usedAt: new Date() });
    res = await canjear(local, { email, code: '333333', newPassword: NUEVA });
    respuestas.push({ caso: 'ya usado', status: res.status, body: res.body });

    await emitirCodigo(local, '444444');
    res = await canjear(local, { email, code: '999999', newPassword: NUEVA });
    respuestas.push({ caso: 'incorrecto', status: res.status, body: res.body });

    res = await canjear(local, {
      email: 'nadie@ejemplo.com',
      code: '444444',
      newPassword: NUEVA,
    });
    respuestas.push({ caso: 'email inexistente', status: res.status, body: res.body });

    const primero = respuestas[0]!;

    for (const r of respuestas) {
      expect(r.status, r.caso).toBe(400);
      expect({ ...(r.body as Record<string, unknown>), requestId: null }, r.caso).toEqual(
        { ...(primero.body as Record<string, unknown>), requestId: null },
      );
    }

    // Y con todo eso, la clave original sigue siendo la que vale.
    await entrar(local, CLAVE);
  });

  it('el error devuelto es problem+json, igual que uno lanzado', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    await emitirCodigo(local, '123456');

    const res = await canjear(local, {
      email: await emailDelDueno(local),
      code: '999999',
      newPassword: NUEVA,
    });

    // El canje fallido devuelve el error en vez de lanzarlo, para que el intento
    // quede confirmado. La respuesta tiene que ser indistinguible igual.
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body.type).toBe('/errors/validation_error');
    expect(res.body.title).toBe('Datos invalidos');
    expect(res.body.status).toBe(400);
    expect(res.body.requestId).toBeTypeOf('string');
    expect(res.body.requestId).not.toBe('unknown');
  });
});

describe('limite de cinco intentos', () => {
  it('el intento fallido queda CONFIRMADO en la base', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const email = await emailDelDueno(local);
    await emitirCodigo(local, '123456');

    await canjear(local, { email, code: '999999', newPassword: NUEVA });

    const codigos = await leerCodigos(local);

    // Si el error se lanzara en vez de devolverse, la transaccion se revertiria
    // y esto seria 0: el limite de cinco intentos no existiria.
    expect(codigos.at(-1)!.attempts).toBe(1);
  });

  it('a los cinco fallos el codigo deja de servir aunque despues se acierte', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const email = await emailDelDueno(local);
    await emitirCodigo(local, '123456');

    for (let i = 0; i < MAX_RESET_ATTEMPTS; i++) {
      const res = await canjear(local, { email, code: '999999', newPassword: NUEVA });
      expect(res.status, `intento ${String(i + 1)}`).toBe(400);
    }

    expect(await (async () => (await leerCodigos(local)).at(-1)!.attempts)()).toBe(
      MAX_RESET_ATTEMPTS,
    );

    // Con el codigo correcto, y ya no sirve.
    const conElBueno = await canjear(local, {
      email,
      code: '123456',
      newPassword: NUEVA,
    });
    expect(conElBueno.status).toBe(400);

    await entrar(local, CLAVE);
  });

  it('un acierto no suma intentos', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const email = await emailDelDueno(local);
    await emitirCodigo(local, '123456');

    await canjear(local, { email, code: '123456', newPassword: NUEVA });

    expect((await leerCodigos(local)).at(-1)!.attempts).toBe(0);
  });
});

describe('forma del codigo', () => {
  it('rechaza algo que no sean seis digitos, sin tocar la base', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const email = await emailDelDueno(local);
    await emitirCodigo(local, '123456');

    for (const code of ['12345', '1234567', 'abcdef', '12 456', '']) {
      const res = await canjear(local, { email, code, newPassword: NUEVA });
      expect(res.status, `codigo ${JSON.stringify(code)}`).toBe(400);
    }

    // Lo rechaza la validacion, antes de llegar al caso de uso: no se gasta un
    // argon2 ni se consume un intento por cada basura que llegue.
    expect((await leerCodigos(local)).at(-1)!.attempts).toBe(0);
  });
});

describe('CSRF', () => {
  it('el canje sin Sec-Fetch-Site ni Origin se rechaza', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    await emitirCodigo(local, '123456');

    const res = await request(app)
      .post(`${local.base}/auth/password-reset/confirm`)
      .set('Content-Type', 'application/json')
      .send({
        email: await emailDelDueno(local),
        code: '123456',
        newPassword: NUEVA,
      });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('csrf_rejected');

    await entrar(local, CLAVE);
  });
});

/**
 * Que el codigo llegue al email se prueba con dobles: la implementacion
 * cableada hoy solo escribe en el log, y el codigo no sale por la respuesta ni
 * se puede leer de la base.
 */
describe('el codigo que se manda por email', () => {
  const tx = {} as Tx;

  const owner: OwnerForReset = {
    id: 'u1',
    name: 'Ana',
    email: 'ana@ejemplo.com',
    tenantName: 'Rotiseria Ana',
  };

  function servicio(emitido: { codeHash?: string } = {}): AuthService {
    const resets = {
      findOwnerByEmail: () => Promise.resolve(owner),
      issueCode: (_tx: Tx, data: { codeHash: string }) => {
        emitido.codeHash = data.codeHash;
        return Promise.resolve('c1');
      },
    } as unknown as PasswordResetRepository;

    const crypto = {
      hashPassword,
      verifyPassword,
      verifyAgainstDecoy,
    } as unknown as AuthCrypto;

    return new AuthService(
      {} as unknown as SessionRepository,
      {} as never,
      crypto,
      resets,
    );
  }

  it('el email lleva el codigo de seis digitos y dice cuanto dura', async () => {
    const emitido: { codeHash?: string } = {};

    const mail = await servicio(emitido).requestPasswordReset(tx, {
      tenantId: 't1',
      email: 'ana@ejemplo.com',
    });

    expect(mail?.to).toBe('ana@ejemplo.com');
    expect(mail?.subject).toContain('Rotiseria Ana');
    expect(mail?.text).toContain('10 minutos');
    expect(mail?.text).toContain('Si no pediste este codigo');

    const codigo = /Tu codigo es: (\d{6})/.exec(mail?.text ?? '')?.[1];
    expect(codigo, 'el codigo esta en el cuerpo').toMatch(/^\d{6}$/);

    // Y lo que quedo guardado es el hash de ESE codigo, no otra cosa.
    expect(emitido.codeHash).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(emitido.codeHash!, codigo!)).toBe(true);
  });
});
