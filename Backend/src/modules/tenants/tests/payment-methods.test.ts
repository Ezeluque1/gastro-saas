import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { disconnectDatabase } from '../../../shared/db/index.js';

import {
  activarYEntrar,
  app,
  auditoria,
  cambiarEstado,
  crearUsuario,
  entrar,
  escritura,
  type LocalListo,
  nuevoLocal,
  sucursalDe,
} from './helpers.js';

/**
 * Los endpoints de `/payment-methods`.
 *
 * El alta del local ya crea cuatro, asi que el escenario arranca con eso.
 *
 * docs/Backend: "Endpoints por modulo" (Local, ajustes, sucursales y medios de
 * pago).
 */

afterAll(async () => {
  await disconnectDatabase();
});

interface MedioVisto {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly active: boolean;
}

async function listar(local: LocalListo, cookie: string): Promise<MedioVisto[]> {
  const res = await request(app)
    .get(`${local.base}/payment-methods`)
    .set('Cookie', cookie);

  expect(res.status, 'listado de medios de pago').toBe(200);

  return res.body.data as MedioVisto[];
}

function crear(local: LocalListo, cookie: string, body: object): request.Test {
  return escritura(request(app).post(`${local.base}/payment-methods`))
    .set('Cookie', cookie)
    .send(body);
}

function renombrar(
  local: LocalListo,
  cookie: string,
  id: string,
  body: object,
): request.Test {
  return escritura(request(app).patch(`${local.base}/payment-methods/${id}`))
    .set('Cookie', cookie)
    .send(body);
}

function darDeBaja(local: LocalListo, cookie: string, id: string): request.Test {
  return escritura(request(app).delete(`${local.base}/payment-methods/${id}`)).set(
    'Cookie',
    cookie,
  );
}

/* -------------------------------------------------------------------------- */

describe('listado', () => {
  it('trae los cuatro que crea el alta, con su tipo', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const medios = await listar(local, cookie);

    expect(medios).toHaveLength(4);
    // El efectivo tiene que estar: es el unico tipo que suma al efectivo
    // esperado en caja.
    expect(medios.some((m) => m.type === 'cash')).toBe(true);
    expect(medios.every((m) => m.active)).toBe(true);
  });

  it('lo lee cualquier usuario del local', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, {
      login: 'caja1',
      templateKey: 'cashier',
      branchId: sucursal,
    });

    // Al cobrar hay que poder elegir uno, asi que es "Sesion" y no un permiso.
    expect((await listar(local, await entrar(local, 'caja1'))).length).toBe(4);
  });

  it('sin sesion, 401', async () => {
    const local = await nuevoLocal();

    expect((await request(app).get(`${local.base}/payment-methods`)).status).toBe(401);
  });

  it('no trae los de otro local', async () => {
    const unLocal = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    const cookie = await activarYEntrar(unLocal);
    const otra = await activarYEntrar(otroLocal);

    await crear(otroLocal, otra, { name: 'Cuenta DNI', type: 'wallet' });

    expect(await listar(unLocal, cookie)).toHaveLength(4);
  });
});

describe('alta', () => {
  it('crea el medio y lo audita', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await crear(local, cookie, { name: 'Cuenta DNI', type: 'wallet' });

    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Cuenta DNI');
    expect(res.body.type).toBe('wallet');
    expect(res.body.active).toBe(true);
    expect(res.headers['location']).toContain(
      `/payment-methods/${res.body.id as string}`,
    );

    expect(
      (await auditoria(local, 'payment_methods', res.body.id as string))[0]!.action,
    ).toBe('created');
    expect(await listar(local, cookie)).toHaveLength(5);
  });

  it('rechaza un tipo que no existe', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // Los cuatro del enum y nada mas: el tipo decide si suma al efectivo
    // esperado, asi que uno inventado dejaria la caja sin cuadrar.
    const res = await crear(local, cookie, { name: 'Cripto', type: 'bitcoin' });

    expect(res.status).toBe(400);
  });

  it('admite dos medios con el mismo nombre', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // Igual que las sucursales: no hay indice unico. Se afirma para dejarlo
    // registrado, no porque sea deseable.
    expect((await crear(local, cookie, { name: 'Efectivo', type: 'cash' })).status).toBe(
      201,
    );
  });

  it('un nombre en blanco da 400', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    expect((await crear(local, cookie, { name: '   ', type: 'cash' })).status).toBe(400);
  });

  it('sin settings.manage no se crea', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    await crearUsuario(local, { login: 'jefe', templateKey: 'manager', branchId: null });

    const res = await crear(local, await entrar(local, 'jefe'), {
      name: 'Cuenta DNI',
      type: 'wallet',
    });

    expect(res.status).toBe(403);
    expect(res.body.permission).toBe('settings.manage');
  });
});

describe('renombrar', () => {
  it('cambia el nombre y lo audita', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const medio = (await listar(local, cookie))[0]!;

    const res = await renombrar(local, cookie, medio.id, { name: 'Tarjeta de debito' });

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Tarjeta de debito');
    // El tipo no cambia.
    expect(res.body.type).toBe(medio.type);

    expect((await auditoria(local, 'payment_methods', medio.id))[0]!.action).toBe(
      'renamed',
    );
  });

  it('NO deja cambiar el tipo', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const medio = (await listar(local, cookie)).find((m) => m.type !== 'cash')!;

    // El esquema es estricto. Cambiar el tipo cuando ya hubo pagos dejaria las
    // rendiciones viejas sin explicacion: para eso se da de baja y se crea otro.
    const res = await renombrar(local, cookie, medio.id, {
      name: medio.name,
      type: 'cash',
    });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('un id que no existe da 404 y uno de otro local tambien', async () => {
    const unLocal = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    const cookie = await activarYEntrar(unLocal);
    const otra = await activarYEntrar(otroLocal);
    const ajeno = (await listar(otroLocal, otra))[0]!;

    expect((await renombrar(unLocal, cookie, randomUUID(), { name: 'X' })).status).toBe(
      404,
    );
    expect((await renombrar(unLocal, cookie, ajeno.id, { name: 'X' })).status).toBe(404);
  });
});

describe('baja', () => {
  it('desactiva y conserva el medio en el listado', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const medio = (await listar(local, cookie)).find((m) => m.type !== 'cash')!;

    expect((await darDeBaja(local, cookie, medio.id)).status).toBe(204);

    const medios = await listar(local, cookie);

    // "La baja desactiva el medio y conserva los pagos historicos": la fila se
    // queda, porque los pagos viejos la referencian.
    expect(medios).toHaveLength(4);
    expect(medios.find((m) => m.id === medio.id)?.active).toBe(false);
    // Los activos primero: es el orden en que se eligen al cobrar.
    expect(medios[0]!.active).toBe(true);

    expect((await auditoria(local, 'payment_methods', medio.id))[0]!.action).toBe(
      'deactivated',
    );
  });

  it('darlo de baja dos veces no es un error ni audita de nuevo', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const medio = (await listar(local, cookie)).find((m) => m.type !== 'cash')!;

    expect((await darDeBaja(local, cookie, medio.id)).status).toBe(204);
    expect((await darDeBaja(local, cookie, medio.id)).status).toBe(204);

    // El estado pedido es el estado actual, asi que dos clics no dejan dos
    // entradas iguales en el historial. Mismo criterio que reactivar un usuario
    // que ya esta activo.
    const entradas = await auditoria(local, 'payment_methods', medio.id);
    expect(entradas.filter((e) => e.action === 'deactivated')).toHaveLength(1);
  });

  it('un id que no existe da 404', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    expect((await darDeBaja(local, cookie, randomUUID())).status).toBe(404);
  });

  it('hoy se pueden dar de baja TODOS, y el local queda sin forma de cobrar', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    for (const medio of await listar(local, cookie)) {
      expect((await darDeBaja(local, cookie, medio.id)).status, medio.name).toBe(204);
    }

    // No es deseable y esta anotado como pendiente: la tabla de endpoints solo
    // pide que la baja conserve el historial, y no hay un `last_payment_method`
    // en el documento. Se deja la prueba para que, si se agrega la regla, se
    // ponga en rojo y haya que decidirlo.
    expect((await listar(local, cookie)).every((m) => !m.active)).toBe(true);
  });

  it('sin settings.manage no se da de baja', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const medio = (await listar(local, cookie))[0]!;
    await crearUsuario(local, { login: 'jefe', templateKey: 'manager', branchId: null });

    expect((await darDeBaja(local, await entrar(local, 'jefe'), medio.id)).status).toBe(
      403,
    );
    expect(cookie).toBeTypeOf('string');
  });
});

describe('estado del local', () => {
  it('con el local suspendido se lee pero no se escribe', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const medio = (await listar(local, cookie))[0]!;
    await cambiarEstado(local, 'suspended');

    expect((await listar(local, cookie)).length).toBe(4);

    expect((await crear(local, cookie, { name: 'X', type: 'cash' })).status).toBe(403);
    const patch = await renombrar(local, cookie, medio.id, { name: 'X' });
    expect(patch.status).toBe(403);
    expect(patch.body.code).toBe('tenant_suspended');
    expect((await darDeBaja(local, cookie, medio.id)).status).toBe(403);
  });
});
