import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { disconnectDatabase, withTenant } from '../../../shared/db/index.js';
import { ALL_PERMISSIONS } from '../index.js';

import {
  activarYEntrar,
  app,
  cambiarEstado,
  crearUsuario,
  entrar,
  escritura,
  type LocalListo,
  nuevoLocal,
  sucursalDe,
} from './helpers.js';

/**
 * Los endpoints de roles.
 *
 * El escenario arranca siempre con los cuatro roles que `create_tenant` copia de
 * la plantilla, porque es el estado real de un local nuevo y porque las reglas
 * que importan (que el Dueno no se edita, que los de sistema no se borran) solo
 * se pueden probar sobre ellos.
 *
 * docs/Backend: "Endpoints por modulo" (Usuarios y roles).
 */

afterAll(async () => {
  await disconnectDatabase();
});

interface RolVisto {
  readonly id: string;
  readonly name: string;
  readonly isSystem: boolean;
  readonly templateKey: string | null;
  readonly version: number;
  readonly users: number;
  readonly permissionCount: number;
  readonly permissions?: readonly string[];
  readonly permissionsEditable?: boolean;
}

async function listar(local: LocalListo, cookie: string): Promise<RolVisto[]> {
  const res = await request(app).get(`${local.base}/roles`).set('Cookie', cookie);
  expect(res.status, 'listado de roles').toBe(200);
  return res.body.data as RolVisto[];
}

async function porPlantilla(
  local: LocalListo,
  cookie: string,
  templateKey: string,
): Promise<RolVisto> {
  const rol = (await listar(local, cookie)).find((r) => r.templateKey === templateKey);
  expect(rol, `rol ${templateKey}`).toBeDefined();
  return rol!;
}

function ver(local: LocalListo, cookie: string, id: string): request.Test {
  return request(app).get(`${local.base}/roles/${id}`).set('Cookie', cookie);
}

function crear(local: LocalListo, cookie: string, body: object): request.Test {
  return escritura(request(app).post(`${local.base}/roles`))
    .set('Cookie', cookie)
    .send(body);
}

function renombrar(
  local: LocalListo,
  cookie: string,
  id: string,
  body: object,
): request.Test {
  return escritura(request(app).patch(`${local.base}/roles/${id}`))
    .set('Cookie', cookie)
    .send(body);
}

function ponerPermisos(
  local: LocalListo,
  cookie: string,
  id: string,
  body: object,
): request.Test {
  return escritura(request(app).put(`${local.base}/roles/${id}/permissions`))
    .set('Cookie', cookie)
    .send(body);
}

function borrar(
  local: LocalListo,
  cookie: string,
  id: string,
  version: number | string,
): request.Test {
  return escritura(
    request(app).delete(`${local.base}/roles/${id}?version=${String(version)}`),
  ).set('Cookie', cookie);
}

/** Las entradas de auditoria de un rol, de la mas nueva a la mas vieja. */
function auditoria(
  local: LocalListo,
  entityId: string,
): Promise<{ action: string; before: unknown; after: unknown; userId: string | null }[]> {
  return withTenant(local.tenantId, async (tx) =>
    tx.auditLogEntry.findMany({
      where: { entity: 'roles', entityId },
      orderBy: { createdAt: 'desc' },
      select: { action: true, before: true, after: true, userId: true },
    }),
  );
}

/* -------------------------------------------------------------------------- */

describe('listado', () => {
  it('trae los cuatro roles de la plantilla', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const roles = await listar(local, cookie);

    expect(roles.map((r) => r.templateKey).sort()).toEqual([
      'cashier',
      'courier',
      'manager',
      'owner',
    ]);
    expect(roles.every((r) => r.isSystem)).toBe(true);
    expect(roles.every((r) => r.version === 1)).toBe(true);
  });

  it('el Dueno no tiene filas de permisos, y los demas si', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const roles = await listar(local, cookie);
    const dueno = roles.find((r) => r.templateKey === 'owner')!;

    // Es la decision de diseno mas facil de romper sin darse cuenta: el Dueno
    // tiene TODO por calculo, y cero filas en role_permissions.
    expect(dueno.permissionCount).toBe(0);

    for (const otro of roles.filter((r) => r.templateKey !== 'owner')) {
      expect(otro.permissionCount, otro.name).toBeGreaterThan(0);
    }
  });

  it('cuenta los usuarios asignados', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);

    expect((await porPlantilla(local, cookie, 'owner')).users).toBe(1);
    expect((await porPlantilla(local, cookie, 'cashier')).users).toBe(0);

    await crearUsuario(local, {
      login: 'caja1',
      templateKey: 'cashier',
      branchId: sucursal,
    });

    // El frontend lo usa para no ofrecer borrar un rol que va a dar 422.
    expect((await porPlantilla(local, cookie, 'cashier')).users).toBe(1);
  });

  it('no se cachea', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await request(app).get(`${local.base}/roles`).set('Cookie', cookie);

    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('detalle', () => {
  it('trae los permisos del rol', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const encargado = await porPlantilla(local, cookie, 'manager');

    const res = await ver(local, cookie, encargado.id);

    expect(res.status).toBe(200);
    expect(res.body.permissions).toContain('orders.view');
    expect(res.body.permissions).toContain('cash.open');
    // No tiene los de alcance total del Dueno.
    expect(res.body.permissions).not.toContain('roles.manage');
    expect(res.body.permissionsEditable).toBe(true);
  });

  it('el rol Dueno se marca como no editable', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const dueno = await porPlantilla(local, cookie, 'owner');

    const res = await ver(local, cookie, dueno.id);

    // Lo decide el servidor: si el frontend repitiera la regla, un dia
    // quedarian en desacuerdo.
    expect(res.body.permissionsEditable).toBe(false);
    expect(res.body.permissions).toEqual([]);
  });

  it('un id que no existe da 404', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await ver(local, cookie, randomUUID());

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('not_found');
  });

  it('un id que no es UUID da 400', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await ver(local, cookie, 'no-es-uuid');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('el rol de OTRO local da 404, no 403', async () => {
    const unLocal = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    const cookie = await activarYEntrar(unLocal);
    const ajena = await activarYEntrar(otroLocal);
    const ajeno = await porPlantilla(otroLocal, ajena, 'manager');

    const res = await ver(unLocal, cookie, ajeno.id);

    // Mismo error que un id inventado: no se puede averiguar que roles existen
    // en otros locales.
    expect(res.status).toBe(404);
  });
});

describe('alta', () => {
  it('crea un rol sin permisos y lo audita', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await crear(local, cookie, { name: 'Repositor' });

    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Repositor');
    // Un rol que crea el local nunca es de sistema ni tiene clave de plantilla.
    expect(res.body.isSystem).toBe(false);
    expect(res.body.templateKey).toBeNull();
    expect(res.body.permissions).toEqual([]);
    expect(res.body.version).toBe(1);
    expect(res.headers['location']).toContain(`/roles/${res.body.id as string}`);

    const entradas = await auditoria(local, res.body.id as string);
    expect(entradas).toHaveLength(1);
    expect(entradas[0]!.action).toBe('created');
    expect(entradas[0]!.before).toBeNull();
    expect(entradas[0]!.after).toEqual({ name: 'Repositor' });
  });

  it('recorta el nombre', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await crear(local, cookie, { name: '  Repositor  ' });

    expect(res.body.name).toBe('Repositor');
  });

  it('un nombre en blanco da 400', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // Sin el recorte antes de medir, tres espacios pasarian como un nombre de
    // tres caracteres.
    const res = await crear(local, cookie, { name: '   ' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('un nombre repetido da 409 already_exists', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    expect((await crear(local, cookie, { name: 'Repositor' })).status).toBe(201);

    const res = await crear(local, cookie, { name: 'Repositor' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('already_exists');
  });

  it('el mismo nombre que un rol de plantilla tambien choca', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await crear(local, cookie, { name: 'Encargado' });

    expect(res.status).toBe(409);
  });

  it('dos locales pueden tener un rol con el mismo nombre', async () => {
    const unLocal = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    const cookie = await activarYEntrar(unLocal);
    const otra = await activarYEntrar(otroLocal);

    expect((await crear(unLocal, cookie, { name: 'Repositor' })).status).toBe(201);

    // La unicidad es por local, no global.
    expect((await crear(otroLocal, otra, { name: 'Repositor' })).status).toBe(201);
  });

  it('no se puede fijar isSystem ni templateKey desde el cuerpo', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // El esquema es estricto: un campo de mas es un 400, no un campo ignorado.
    // Si se ignorara en silencio, un cuerpo asi podria fabricar un segundo rol
    // `owner`.
    const res = await crear(local, cookie, {
      name: 'Falso Dueno',
      isSystem: true,
      templateKey: 'owner',
    });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('sin verificacion de origen no crea nada', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await request(app)
      .post(`${local.base}/roles`)
      .set('Cookie', cookie)
      .set('Content-Type', 'application/json')
      .send({ name: 'Repositor' });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('csrf_rejected');
    expect(await listar(local, cookie)).toHaveLength(4);
  });
});

describe('renombrar', () => {
  it('cambia el nombre, sube la version y lo audita', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const creado = await crear(local, cookie, { name: 'Repositor' });
    const id = creado.body.id as string;

    const res = await renombrar(local, cookie, id, { name: 'Depositero', version: 1 });

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Depositero');
    expect(res.body.version).toBe(2);

    const entradas = await auditoria(local, id);
    expect(entradas[0]!.action).toBe('renamed');
    expect(entradas[0]!.before).toEqual({ name: 'Repositor' });
    expect(entradas[0]!.after).toEqual({ name: 'Depositero' });
  });

  it('un rol de SISTEMA se puede renombrar', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const cajero = await porPlantilla(local, cookie, 'cashier');

    // Es la contradiccion que se resolvio en la 2.2: renombrar un rol de
    // sistema esta PERMITIDO, y para eso existe template_key. Un local que le
    // dice "Cajero" al Recepcionista tiene que poder.
    const res = await renombrar(local, cookie, cajero.id, {
      name: 'Cajero',
      version: cajero.version,
    });

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Cajero');
    // La clave de plantilla NO cambia: es lo que mantiene al codigo funcionando
    // despues del cambio de nombre.
    expect(res.body.templateKey).toBe('cashier');
    expect(res.body.isSystem).toBe(true);
  });

  it('el rol Dueno tambien se puede renombrar', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const dueno = await porPlantilla(local, cookie, 'owner');

    const res = await renombrar(local, cookie, dueno.id, {
      name: 'Propietario',
      version: dueno.version,
    });

    expect(res.status).toBe(200);
    expect(res.body.templateKey).toBe('owner');

    // Y sigue teniendo todos los permisos: se calculan por template_key, no por
    // el nombre.
    const sigue = await request(app)
      .get(`${local.base}/permissions`)
      .set('Cookie', cookie);
    expect(sigue.status).toBe(200);
  });

  it('una version vieja da 409 con la version actual', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const creado = await crear(local, cookie, { name: 'Repositor' });
    const id = creado.body.id as string;

    expect(
      (await renombrar(local, cookie, id, { name: 'Depositero', version: 1 })).status,
    ).toBe(200);

    // Segundo cliente que cargo la pantalla antes del primer cambio.
    const res = await renombrar(local, cookie, id, { name: 'Otro', version: 1 });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('version_conflict');
    // Con la version actual el frontend puede recargar sin adivinar.
    expect(res.body.currentVersion).toBe(2);

    // Y el nombre NO cambio.
    expect((await ver(local, cookie, id)).body.name).toBe('Depositero');
  });

  it('sin version da 400, no 409', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const creado = await crear(local, cookie, { name: 'Repositor' });

    // Olvidarse la version es un error del cliente, no un conflicto: sin esto,
    // omitirla seria una forma de saltear el control.
    const res = await renombrar(local, cookie, creado.body.id as string, {
      name: 'Depositero',
    });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('un nombre ya usado da 409 already_exists y no toca la version', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const creado = await crear(local, cookie, { name: 'Repositor' });
    const id = creado.body.id as string;

    const res = await renombrar(local, cookie, id, { name: 'Encargado', version: 1 });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('already_exists');

    const sigue = await ver(local, cookie, id);
    expect(sigue.body.name).toBe('Repositor');
    expect(sigue.body.version).toBe(1);
  });

  it('un id que no existe da 404 y no 409, aunque la version este mal', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // Importa la diferencia: un 409 sobre un id inventado le diria al cliente
    // que el rol existe.
    const res = await renombrar(local, cookie, randomUUID(), {
      name: 'Depositero',
      version: 99,
    });

    expect(res.status).toBe(404);
  });
});

describe('reemplazar los permisos', () => {
  it('deja el conjunto exacto que se manda y lo audita entero', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const cajero = await porPlantilla(local, cookie, 'cashier');
    const antes = (await ver(local, cookie, cajero.id)).body.permissions as string[];

    const res = await ponerPermisos(local, cookie, cajero.id, {
      permissions: ['orders.view', 'orders.create', 'cash.open'],
      version: cajero.version,
    });

    expect(res.status).toBe(200);
    // Reemplaza, no suma: lo que no viene se va.
    expect(res.body.permissions).toEqual(['cash.open', 'orders.create', 'orders.view']);
    expect(res.body.version).toBe(cajero.version + 1);

    const entradas = await auditoria(local, cajero.id);
    expect(entradas[0]!.action).toBe('permissions_replaced');
    // El conjunto entero antes y despues: es lo que permite reconstruir que
    // podia hacer el rol en una fecha dada.
    expect(entradas[0]!.before).toEqual({ permissions: antes });
    expect(entradas[0]!.after).toEqual({
      permissions: ['cash.open', 'orders.create', 'orders.view'],
    });
  });

  it('acepta un conjunto vacio', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const cajero = await porPlantilla(local, cookie, 'cashier');

    // Un rol sin permisos sirve para dejar a alguien sin acceso sin borrarle el
    // usuario.
    const res = await ponerPermisos(local, cookie, cajero.id, {
      permissions: [],
      version: cajero.version,
    });

    expect(res.status).toBe(200);
    expect(res.body.permissions).toEqual([]);
    expect(res.body.permissionCount).toBe(0);
  });

  it('descarta los repetidos en vez de fallar', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const cajero = await porPlantilla(local, cookie, 'cashier');

    // Es un conjunto: mandar dos veces el mismo permiso expresa lo mismo. Sin
    // esto chocaria contra el indice unico y saldria un 409 incomprensible.
    const res = await ponerPermisos(local, cookie, cajero.id, {
      permissions: ['orders.view', 'orders.view', 'cash.open'],
      version: cajero.version,
    });

    expect(res.status).toBe(200);
    expect(res.body.permissions).toEqual(['cash.open', 'orders.view']);
  });

  it('acepta el catalogo completo', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const encargado = await porPlantilla(local, cookie, 'manager');

    const res = await ponerPermisos(local, cookie, encargado.id, {
      permissions: [...ALL_PERMISSIONS],
      version: encargado.version,
    });

    expect(res.status).toBe(200);
    expect(res.body.permissions).toHaveLength(ALL_PERMISSIONS.length);
  });

  it('un permiso que no esta en el catalogo da 400', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const cajero = await porPlantilla(local, cookie, 'cashier');

    // `permission_code` es texto libre en la base, asi que sin esta validacion
    // se guardaria una fila que ningun endpoint exige: el Dueno creeria que
    // otorgo algo y no otorgo nada.
    const res = await ponerPermisos(local, cookie, cajero.id, {
      permissions: ['orders.view', 'orders.teleport'],
      version: cajero.version,
    });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');

    // Y no se guardo ninguno de los dos.
    const sigue = await ver(local, cookie, cajero.id);
    expect(sigue.body.version).toBe(cajero.version);
    expect(sigue.body.permissions).toContain('orders.print');
  });

  it('el rol Dueno responde 422 system_role_locked', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const dueno = await porPlantilla(local, cookie, 'owner');

    // Sus permisos se calculan en el codigo: aceptar el cambio guardaria filas
    // sin ningun efecto.
    const res = await ponerPermisos(local, cookie, dueno.id, {
      permissions: ['orders.view'],
      version: dueno.version,
    });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('system_role_locked');

    const sigue = await ver(local, cookie, dueno.id);
    expect(sigue.body.permissions).toEqual([]);
    expect(sigue.body.version).toBe(dueno.version);
  });

  it('los demas roles de sistema SI se editan', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // El documento dice que los roles iniciales traen un conjunto por defecto
    // "que el Dueno puede editar": el bloqueo es solo del Dueno, no de todo rol
    // de sistema.
    for (const key of ['manager', 'cashier', 'courier']) {
      const rol = await porPlantilla(local, cookie, key);

      const res = await ponerPermisos(local, cookie, rol.id, {
        permissions: ['orders.view'],
        version: rol.version,
      });

      expect(res.status, key).toBe(200);
    }
  });

  it('una version vieja da 409 y no toca los permisos', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const cajero = await porPlantilla(local, cookie, 'cashier');

    expect(
      (
        await ponerPermisos(local, cookie, cajero.id, {
          permissions: ['orders.view'],
          version: cajero.version,
        })
      ).status,
    ).toBe(200);

    const res = await ponerPermisos(local, cookie, cajero.id, {
      permissions: ['cash.open'],
      version: cajero.version,
    });

    expect(res.status).toBe(409);
    expect(res.body.currentVersion).toBe(cajero.version + 1);

    // El borrado NO quedo a medias: el conjunto es el del primer cambio.
    expect((await ver(local, cookie, cajero.id)).body.permissions).toEqual([
      'orders.view',
    ]);
  });

  it('el cambio rige en la proxima request', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, { login: 'jefe', templateKey: 'manager', branchId: null });
    const suya = await entrar(local, 'jefe');

    const encargado = await porPlantilla(local, cookie, 'manager');

    expect(
      (await request(app).get(`${local.base}/roles`).set('Cookie', suya)).status,
      'el Encargado no administra roles por plantilla',
    ).toBe(403);

    // El Dueno le da roles.manage con alcance total.
    expect(
      (
        await ponerPermisos(local, cookie, encargado.id, {
          permissions: ['roles.manage'],
          version: encargado.version,
        })
      ).status,
    ).toBe(200);

    // Sin volver a entrar: los permisos se leen en CADA request, no se guardan
    // en la sesion.
    const ahora = await request(app).get(`${local.base}/roles`).set('Cookie', suya);
    expect(ahora.status).toBe(200);
    expect(sucursal).toBeTypeOf('string');
  });

  it('quitar un permiso corta el acceso en la proxima request', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, {
      login: 'caja1',
      templateKey: 'cashier',
      branchId: sucursal,
    });
    const suya = await entrar(local, 'caja1');

    expect(
      (await request(app).get(`${local.base}/auth/me`).set('Cookie', suya)).status,
    ).toBe(200);

    const cajero = await porPlantilla(local, cookie, 'cashier');
    expect(
      (
        await ponerPermisos(local, cookie, cajero.id, {
          permissions: [],
          version: cajero.version,
        })
      ).status,
    ).toBe(200);

    // La sesion sigue valida (no se la revoca por cambiar permisos), pero ya no
    // puede nada. Es la mitad que importa: el acceso se corta sin esperar a que
    // la sesion venza.
    const me = await request(app).get(`${local.base}/auth/me`).set('Cookie', suya);
    expect(me.status).toBe(200);
    expect(me.body.permissions.tenantWide).toEqual([]);
    // La asignacion a la sucursal SIGUE existiendo: lo que quedo vacio es lo
    // que el rol concede. Son dos cosas distintas, y el usuario conserva su
    // sucursal para cuando el Dueno le devuelva permisos.
    expect(me.body.permissions.byBranch).toEqual({ [sucursal]: [] });
  });
});

describe('baja', () => {
  it('borra un rol creado por el local y lo audita antes de borrarlo', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const creado = await crear(local, cookie, { name: 'Repositor' });
    const id = creado.body.id as string;

    const res = await borrar(local, cookie, id, 1);

    expect(res.status).toBe(204);
    expect((await ver(local, cookie, id)).status).toBe(404);

    // La entrada sobrevive al rol: `audit_log` no referencia a `roles`, y para
    // eso sirve — saber que existio un rol que ya no esta.
    const entradas = await auditoria(local, id);
    expect(entradas[0]!.action).toBe('deleted');
    expect(entradas[0]!.before).toEqual({ name: 'Repositor', permissions: [] });
  });

  it('un rol de sistema da 422 system_role_locked', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    for (const key of ['owner', 'manager', 'cashier', 'courier']) {
      const rol = await porPlantilla(local, cookie, key);

      const res = await borrar(local, cookie, rol.id, rol.version);

      expect(res.status, key).toBe(422);
      expect(res.body.code).toBe('system_role_locked');
    }

    expect(await listar(local, cookie)).toHaveLength(4);
  });

  it('un rol con usuarios da 422 role_in_use', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    const creado = await crear(local, cookie, { name: 'Repositor' });
    const id = creado.body.id as string;

    await withTenant(local.tenantId, async (tx) => {
      const user = await tx.user.create({
        data: { tenantId: local.tenantId, login: 'depo1', name: 'Carlos' },
        select: { id: true },
      });
      await tx.userBranchRole.create({
        data: {
          tenantId: local.tenantId,
          userId: user.id,
          branchId: sucursal,
          roleId: id,
        },
      });
    });

    const res = await borrar(local, cookie, id, 1);

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('role_in_use');
    // Cuantos son, para que el mensaje del frontend sea concreto.
    expect(res.body.users).toBe(1);
    expect((await ver(local, cookie, id)).status).toBe(200);
  });

  it('una version vieja da 409 y no borra', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const creado = await crear(local, cookie, { name: 'Repositor' });
    const id = creado.body.id as string;

    expect(
      (await renombrar(local, cookie, id, { name: 'Depositero', version: 1 })).status,
    ).toBe(200);

    const res = await borrar(local, cookie, id, 1);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('version_conflict');
    expect((await ver(local, cookie, id)).status).toBe(200);
  });

  it('sin version da 400', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const creado = await crear(local, cookie, { name: 'Repositor' });

    const res = await escritura(
      request(app).delete(`${local.base}/roles/${creado.body.id as string}`),
    ).set('Cookie', cookie);

    expect(res.status).toBe(400);
  });

  it('un id que no existe da 404', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    expect((await borrar(local, cookie, randomUUID(), 1)).status).toBe(404);
  });

  it('borrar dos veces da 404 la segunda', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const creado = await crear(local, cookie, { name: 'Repositor' });
    const id = creado.body.id as string;

    expect((await borrar(local, cookie, id, 1)).status).toBe(204);
    expect((await borrar(local, cookie, id, 1)).status).toBe(404);
  });
});

describe('permisos y estado del local', () => {
  it('sin roles.manage no se puede ni listar', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, {
      login: 'caja1',
      templateKey: 'cashier',
      branchId: sucursal,
    });
    const suya = await entrar(local, 'caja1');

    const res = await request(app).get(`${local.base}/roles`).set('Cookie', suya);

    expect(res.status).toBe(403);
    expect(res.body.permission).toBe('roles.manage');
  });

  it('sin sesion, 401', async () => {
    const local = await nuevoLocal();

    expect((await request(app).get(`${local.base}/roles`)).status).toBe(401);
  });

  it('con el local suspendido el Dueno LEE pero no escribe', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const creado = await crear(local, cookie, { name: 'Repositor' });
    const id = creado.body.id as string;

    await cambiarEstado(local, 'suspended');

    // Lee: la suspension se resuelve pagando, y para eso necesita ver su local.
    expect((await listar(local, cookie)).length).toBeGreaterThan(0);

    // No escribe: es la primera escritura de negocio del proyecto, y el guard de
    // local suspendido se monta aca por primera vez.
    const patch = await renombrar(local, cookie, id, { name: 'Otro', version: 1 });
    expect(patch.status).toBe(403);
    expect(patch.body.code).toBe('tenant_suspended');

    expect((await crear(local, cookie, { name: 'Otro mas' })).status).toBe(403);
    expect((await borrar(local, cookie, id, 1)).status).toBe(403);
    expect(
      (await ponerPermisos(local, cookie, id, { permissions: [], version: 1 })).status,
    ).toBe(403);

    // Y nada cambio.
    expect((await ver(local, cookie, id)).body.name).toBe('Repositor');
  });

  it('con el local en mora se escribe normalmente', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    await cambiarEstado(local, 'past_due');

    // La mora avisa pero no bloquea: es la diferencia con suspended.
    expect((await crear(local, cookie, { name: 'Repositor' })).status).toBe(201);
  });
});
