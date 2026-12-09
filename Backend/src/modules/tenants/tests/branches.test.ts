import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { disconnectDatabase, withTenant } from '../../../shared/db/index.js';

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
 * `GET /tenant` y los endpoints de `/branches`.
 *
 * docs/Backend: "Endpoints por modulo" (Local, ajustes, sucursales y medios de
 * pago).
 */

afterAll(async () => {
  await disconnectDatabase();
});

const TURNO = [
  { from: '11:00', to: '15:00' },
  { from: '19:30', to: '00:30' },
];

interface SucursalVista {
  readonly id: string;
  readonly name: string;
  readonly address: string | null;
  readonly phone: string | null;
  readonly schedule: Record<string, { from: string; to: string }[]>;
  readonly active: boolean;
  readonly version: number;
  readonly cashRegisters: number;
}

async function listar(local: LocalListo, cookie: string): Promise<SucursalVista[]> {
  const res = await request(app).get(`${local.base}/branches`).set('Cookie', cookie);

  expect(res.status, 'listado de sucursales').toBe(200);

  return res.body.data as SucursalVista[];
}

function ver(local: LocalListo, cookie: string, id: string): request.Test {
  return request(app).get(`${local.base}/branches/${id}`).set('Cookie', cookie);
}

function crear(local: LocalListo, cookie: string, body: object): request.Test {
  return escritura(request(app).post(`${local.base}/branches`))
    .set('Cookie', cookie)
    .send(body);
}

function editar(
  local: LocalListo,
  cookie: string,
  id: string,
  body: object,
): request.Test {
  return escritura(request(app).patch(`${local.base}/branches/${id}`))
    .set('Cookie', cookie)
    .send(body);
}

function darDeBaja(
  local: LocalListo,
  cookie: string,
  id: string,
  version: number,
): request.Test {
  return escritura(
    request(app).delete(`${local.base}/branches/${id}?version=${String(version)}`),
  ).set('Cookie', cookie);
}

/* -------------------------------------------------------------------------- */

describe('GET /tenant', () => {
  it('trae el local, su plan y cuantas sucursales quedan', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await request(app).get(`${local.base}/tenant`).set('Cookie', cookie);

    expect(res.status).toBe(200);
    expect(res.body.slug).toBe(local.slug);
    expect(res.body.status).toBe('pilot');
    expect(res.body.plan.name).toBe('Base');
    expect(res.body.plan.maxBranches).toBe(5);
    // El alta crea una, asi que quedan cuatro. El `remaining` existe para que
    // el frontend no repita la resta.
    expect(res.body.branches).toEqual({ active: 1, remaining: 4 });
  });

  it('lo ve cualquier usuario del local, no solo el Dueno', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, {
      login: 'caja1',
      templateKey: 'cashier',
      branchId: sucursal,
    });

    // La tabla de endpoints lo marca como "Sesion": sin el local el frontend no
    // puede ni dibujar la pantalla.
    const res = await request(app)
      .get(`${local.base}/tenant`)
      .set('Cookie', await entrar(local, 'caja1'));

    expect(res.status).toBe(200);
  });

  it('sin sesion, 401', async () => {
    const local = await nuevoLocal();

    expect((await request(app).get(`${local.base}/tenant`)).status).toBe(401);
  });
});

describe('listado', () => {
  it('el Dueno ve todas', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    expect((await crear(local, cookie, { name: 'Centro' })).status).toBe(201);

    const sucursales = await listar(local, cookie);

    expect(sucursales).toHaveLength(2);
    // La primera sucursal del alta trae su caja.
    expect(sucursales.some((s) => s.cashRegisters === 1)).toBe(true);
  });

  it('un Encargado de UNA sucursal ve solo la suya', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const primera = await sucursalDe(local);
    await crear(local, cookie, { name: 'Centro' });

    await crearUsuario(local, {
      login: 'jefe1',
      templateKey: 'manager',
      branchId: primera,
    });

    // "Las del alcance del usuario", dice el documento: un Encargado de una
    // sucursal no tiene por que ver el resto de la estructura del local.
    const suyas = await listar(local, await entrar(local, 'jefe1'));

    expect(suyas).toHaveLength(1);
    expect(suyas[0]!.id).toBe(primera);
  });

  it('un Encargado con alcance total ve todas', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    await crear(local, cookie, { name: 'Centro' });

    // `branchId` nulo es "el mismo rol en todas las sucursales", asi que su
    // alcance ya es todo el local.
    await crearUsuario(local, { login: 'jefe', templateKey: 'manager', branchId: null });

    expect(await listar(local, await entrar(local, 'jefe'))).toHaveLength(2);
  });

  it('las dadas de baja siguen saliendo', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const creada = await crear(local, cookie, { name: 'Centro' });
    const id = creada.body.id as string;

    expect((await darDeBaja(local, cookie, id, 1)).status).toBe(204);

    const sucursales = await listar(local, cookie);

    expect(sucursales).toHaveLength(2);
    expect(sucursales.find((s) => s.id === id)?.active).toBe(false);
    // Las activas primero: es el orden en que se las elige en una pantalla.
    expect(sucursales[0]!.active).toBe(true);
  });

  it('no trae sucursales de otro local', async () => {
    const unLocal = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    const cookie = await activarYEntrar(unLocal);
    const otra = await activarYEntrar(otroLocal);
    await crear(otroLocal, otra, { name: 'Centro' });

    expect(await listar(unLocal, cookie)).toHaveLength(1);
  });

  it('no se cachea', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await request(app).get(`${local.base}/branches`).set('Cookie', cookie);

    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('detalle', () => {
  it('trae los horarios', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const creada = await crear(local, cookie, {
      name: 'Centro',
      schedule: { fri: TURNO },
    });

    const res = await ver(local, cookie, creada.body.id as string);

    expect(res.status).toBe(200);
    expect(res.body.schedule.fri).toEqual(TURNO);
  });

  it('una sucursal fuera del alcance da 404, no 403', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const primera = await sucursalDe(local);
    const otra = await crear(local, cookie, { name: 'Centro' });

    await crearUsuario(local, {
      login: 'jefe1',
      templateKey: 'manager',
      branchId: primera,
    });

    // Igual que con RLS: no se puede averiguar que sucursales tiene el local
    // desde una cuenta que no las ve.
    const res = await ver(local, await entrar(local, 'jefe1'), otra.body.id as string);

    expect(res.status).toBe(404);
  });

  it('un id que no existe da 404 y uno de otro local tambien', async () => {
    const unLocal = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    const cookie = await activarYEntrar(unLocal);
    await activarYEntrar(otroLocal);

    expect((await ver(unLocal, cookie, randomUUID())).status).toBe(404);
    expect((await ver(unLocal, cookie, await sucursalDe(otroLocal))).status).toBe(404);
  });

  it('un id que no es UUID da 400', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    expect((await ver(local, cookie, 'no-es-uuid')).status).toBe(400);
  });
});

describe('alta', () => {
  it('crea la sucursal y la audita', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await crear(local, cookie, {
      name: 'Centro',
      address: 'San Martin 123',
      phone: '3514123456',
      schedule: { mon: TURNO },
    });

    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Centro');
    expect(res.body.address).toBe('San Martin 123');
    expect(res.body.version).toBe(1);
    expect(res.body.active).toBe(true);
    // Nace SIN caja: crear la caja fisica es de la Fase 6.
    expect(res.body.cashRegisters).toBe(0);
    expect(res.headers['location']).toContain(`/branches/${res.body.id as string}`);

    const entradas = await auditoria(local, 'branches', res.body.id as string);
    expect(entradas[0]!.action).toBe('created');
  });

  it('nace sin horarios si no se mandan', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await crear(local, cookie, { name: 'Centro' });

    expect(res.body.schedule).toEqual({});
  });

  it('rechaza un horario con tramos solapados', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await crear(local, cookie, {
      name: 'Centro',
      schedule: {
        sat: [
          { from: '11:00', to: '16:00' },
          { from: '15:00', to: '19:00' },
        ],
      },
    });

    expect(res.status).toBe(400);
    // El `pointer` apunta al dia que falla, no al campo entero: es lo que le
    // permite al frontend marcar la fila correcta.
    expect(res.body.errors[0].pointer).toBe('/schedule/sat');
  });

  it('rechaza una hora con formato invalido', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await crear(local, cookie, {
      name: 'Centro',
      schedule: { mon: [{ from: '25:00', to: '23:00' }] },
    });

    expect(res.status).toBe(400);
  });

  it('rechaza un dia que no existe', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // El esquema es estricto: `lunes` no es una clave valida. Sin eso, el
    // horario se guardaria con una clave que nadie lee.
    const res = await crear(local, cookie, {
      name: 'Centro',
      schedule: { lunes: TURNO },
    });

    expect(res.status).toBe(400);
  });

  it('hoy ADMITE dos sucursales con el mismo nombre', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // No es lo que uno esperaria, y la prueba existe para dejarlo registrado:
    // `branches` no tiene indice unico sobre (tenant_id, name), a diferencia de
    // `roles`. Elegir sucursal en una lista con dos "Centro" es confuso, asi que
    // esta anotado como pendiente — pero agregar la restriccion es un cambio de
    // contrato que el documento no pide.
    //
    // Si manana se agrega el indice, esta prueba se pone en rojo y hay que
    // cambiarla por el 409. Eso es exactamente lo que se busca.
    expect((await crear(local, cookie, { name: 'Centro' })).status).toBe(201);
    expect((await crear(local, cookie, { name: 'Centro' })).status).toBe(201);
  });

  it('al llegar al tope del plan da 422 plan_limit_reached', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // El plan Base permite 5 y el alta ya creo una.
    for (const nombre of ['Dos', 'Tres', 'Cuatro', 'Cinco']) {
      expect((await crear(local, cookie, { name: nombre })).status, nombre).toBe(201);
    }

    const res = await crear(local, cookie, { name: 'Seis' });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('plan_limit_reached');
    expect(res.body.maxBranches).toBe(5);
  });

  it('una sucursal dada de baja no ocupa lugar en el tope', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const ids: string[] = [];
    for (const nombre of ['Dos', 'Tres', 'Cuatro', 'Cinco']) {
      ids.push((await crear(local, cookie, { name: nombre })).body.id as string);
    }

    expect((await crear(local, cookie, { name: 'Seis' })).status).toBe(422);

    // Se da de baja una: ya no se opera en ella, asi que libera el lugar.
    expect((await darDeBaja(local, cookie, ids[0]!, 1)).status).toBe(204);

    expect((await crear(local, cookie, { name: 'Seis' })).status).toBe(201);
  });

  it('sin settings.manage no se crea', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    await crearUsuario(local, { login: 'jefe', templateKey: 'manager', branchId: null });

    // `settings.manage` es de alcance total y la plantilla no se lo da al
    // Encargado: la estructura del local es del Dueno.
    const res = await crear(local, await entrar(local, 'jefe'), { name: 'Centro' });

    expect(res.status).toBe(403);
    expect(res.body.permission).toBe('settings.manage');
  });

  it('sin verificacion de origen no crea nada', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await request(app)
      .post(`${local.base}/branches`)
      .set('Cookie', cookie)
      .set('Content-Type', 'application/json')
      .send({ name: 'Centro' });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('csrf_rejected');
    expect(await listar(local, cookie)).toHaveLength(1);
  });
});

describe('edicion', () => {
  it('cambia los datos y los horarios, y sube la version', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const id = await sucursalDe(local);
    const antes = (await ver(local, cookie, id)).body as SucursalVista;

    const res = await editar(local, cookie, id, {
      name: 'Casa Central',
      address: 'Belgrano 45',
      phone: null,
      schedule: { sat: TURNO, sun: [] },
      version: antes.version,
    });

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Casa Central');
    expect(res.body.phone).toBeNull();
    expect(res.body.schedule.sat).toEqual(TURNO);
    expect(res.body.version).toBe(antes.version + 1);

    const entradas = await auditoria(local, 'branches', id);
    expect(entradas[0]!.action).toBe('updated');
  });

  it('una version vieja da 409 y no cambia nada', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const id = await sucursalDe(local);

    const cuerpo = { name: 'Uno', address: null, phone: null, schedule: {}, version: 1 };

    expect((await editar(local, cookie, id, cuerpo)).status).toBe(200);

    const res = await editar(local, cookie, id, { ...cuerpo, name: 'Dos' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('version_conflict');
    expect(res.body.currentVersion).toBe(2);
    expect((await ver(local, cookie, id)).body.name).toBe('Uno');
  });

  it('sin version da 400', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const id = await sucursalDe(local);

    const res = await editar(local, cookie, id, {
      name: 'Uno',
      address: null,
      phone: null,
      schedule: {},
    });

    expect(res.status).toBe(400);
  });

  it('un horario invalido no toca la version', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const id = await sucursalDe(local);

    const res = await editar(local, cookie, id, {
      name: 'Uno',
      address: null,
      phone: null,
      schedule: { mon: [{ from: '10:00', to: '10:00' }] },
      version: 1,
    });

    expect(res.status).toBe(400);
    expect((await ver(local, cookie, id)).body.version).toBe(1);
  });

  it('el PATCH no puede cambiar el estado', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const id = await sucursalDe(local);

    // El esquema es estricto: dar de baja es el DELETE, que ademas chequea que
    // no sea la ultima.
    const res = await editar(local, cookie, id, {
      name: 'Uno',
      address: null,
      phone: null,
      schedule: {},
      version: 1,
      active: false,
    });

    expect(res.status).toBe(400);
  });
});

describe('baja', () => {
  it('da de baja y lo audita', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const creada = await crear(local, cookie, { name: 'Centro' });
    const id = creada.body.id as string;

    expect((await darDeBaja(local, cookie, id, 1)).status).toBe(204);

    expect((await ver(local, cookie, id)).body.active).toBe(false);
    expect((await auditoria(local, 'branches', id))[0]!.action).toBe('deactivated');
  });

  it('la ULTIMA sucursal activa no se puede dar de baja', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const id = await sucursalDe(local);
    const version = (await ver(local, cookie, id)).body.version as number;

    // Sin sucursales no funciona nada: el stock, la caja y los pedidos son por
    // sucursal, y tampoco hay endpoint que reactive una.
    const res = await darDeBaja(local, cookie, id, version);

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('last_branch');
    expect((await ver(local, cookie, id)).body.active).toBe(true);
  });

  it('con dos sucursales se puede dar de baja una', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const primera = await sucursalDe(local);
    await crear(local, cookie, { name: 'Centro' });

    const version = (await ver(local, cookie, primera)).body.version as number;

    expect((await darDeBaja(local, cookie, primera, version)).status).toBe(204);
  });

  it('dar de baja la penultima deja la ultima protegida', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const primera = await sucursalDe(local);
    const segunda = (await crear(local, cookie, { name: 'Centro' })).body.id as string;

    expect((await darDeBaja(local, cookie, segunda, 1)).status).toBe(204);

    // Ahora la primera es la unica activa.
    const version = (await ver(local, cookie, primera)).body.version as number;
    expect((await darDeBaja(local, cookie, primera, version)).status).toBe(422);
  });

  it('una version vieja da 409', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const id = (await crear(local, cookie, { name: 'Centro' })).body.id as string;

    expect((await darDeBaja(local, cookie, id, 99)).status).toBe(409);
    expect((await ver(local, cookie, id)).body.active).toBe(true);
  });

  it('sin version da 400 y un id inexistente 404', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const id = (await crear(local, cookie, { name: 'Centro' })).body.id as string;

    const sinVersion = await escritura(
      request(app).delete(`${local.base}/branches/${id}`),
    ).set('Cookie', cookie);
    expect(sinVersion.status).toBe(400);

    expect((await darDeBaja(local, cookie, randomUUID(), 1)).status).toBe(404);
  });

  it('la caja de la sucursal sobrevive a la baja', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const primera = await sucursalDe(local);
    await crear(local, cookie, { name: 'Centro' });

    const version = (await ver(local, cookie, primera)).body.version as number;
    expect((await darDeBaja(local, cookie, primera, version)).status).toBe(204);

    // Es una baja logica: la caja y su historial siguen ahi. Un borrado real lo
    // impediria el `onDelete: Restrict` de `cash_registers`.
    const cajas = await withTenant(local.tenantId, async (tx) =>
      tx.cashRegister.count({ where: { branchId: primera } }),
    );
    expect(cajas).toBe(1);
  });
});

describe('estado del local', () => {
  it('con el local suspendido el Dueno LEE pero no escribe', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const id = await sucursalDe(local);
    await cambiarEstado(local, 'suspended');

    expect((await listar(local, cookie)).length).toBeGreaterThan(0);
    expect(
      (await request(app).get(`${local.base}/tenant`).set('Cookie', cookie)).status,
    ).toBe(200);

    expect((await crear(local, cookie, { name: 'Centro' })).status).toBe(403);
    const patch = await editar(local, cookie, id, {
      name: 'Otro',
      address: null,
      phone: null,
      schedule: {},
      version: 1,
    });
    expect(patch.status).toBe(403);
    expect(patch.body.code).toBe('tenant_suspended');
  });

  it('con el local suspendido un Recepcionista no lee', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, {
      login: 'caja1',
      templateKey: 'cashier',
      branchId: sucursal,
    });
    const suya = await entrar(local, 'caja1');
    await cambiarEstado(local, 'suspended');

    // La regla por rol tambien vale en las rutas de sola sesion: un
    // Recepcionista no tiene nada que hacer en un local suspendido.
    const res = await request(app).get(`${local.base}/branches`).set('Cookie', suya);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('tenant_suspended');
  });

  it('con el local en mora se escribe normalmente', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    await cambiarEstado(local, 'past_due');

    expect((await crear(local, cookie, { name: 'Centro' })).status).toBe(201);
  });
});
