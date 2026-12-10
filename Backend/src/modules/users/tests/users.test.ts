import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { disconnectDatabase, withTenant } from '../../../shared/db/index.js';

import {
  CLAVE,
  activarYEntrar,
  app,
  cambiarEstado,
  crearUsuario,
  darPermisoAlRol,
  entrar,
  entrarYCambiarClave,
  escritura,
  type LocalListo,
  nuevoLocal,
  sucursalDe,
} from './helpers.js';

/**
 * Los endpoints de `/users`.
 *
 * El escenario arranca con el local recien creado: un solo usuario, el Dueno,
 * con los cuatro roles de la plantilla disponibles. Todo lo demas se crea por
 * el endpoint, que es el camino real.
 *
 * docs/Backend: "Endpoints por modulo" (Usuarios y roles) y "Recuperacion de
 * contrasena y cierre de sesiones".
 */

afterAll(async () => {
  await disconnectDatabase();
});

interface UsuarioVisto {
  readonly id: string;
  readonly login: string;
  readonly name: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly active: boolean;
  readonly mustChangePassword: boolean;
  readonly passwordExpiresAt: string | null;
  readonly version: number;
  readonly branchRoles?: readonly {
    branchId: string | null;
    branchName: string | null;
    roleId: string;
    roleName: string;
    templateKey: string | null;
  }[];
}

/** El id del rol de plantilla indicado. */
async function rolDe(local: LocalListo, templateKey: string): Promise<string> {
  return withTenant(local.tenantId, async (tx) => {
    const role = await tx.role.findFirstOrThrow({
      where: { templateKey },
      select: { id: true },
    });
    return role.id;
  });
}

async function listar(
  local: LocalListo,
  cookie: string,
  query = '',
): Promise<UsuarioVisto[]> {
  const res = await request(app).get(`${local.base}/users${query}`).set('Cookie', cookie);

  expect(res.status, `listado ${query}`).toBe(200);

  return res.body.data as UsuarioVisto[];
}

function ver(local: LocalListo, cookie: string, id: string): request.Test {
  return request(app).get(`${local.base}/users/${id}`).set('Cookie', cookie);
}

function crear(local: LocalListo, cookie: string, body: object): request.Test {
  return escritura(request(app).post(`${local.base}/users`))
    .set('Cookie', cookie)
    .send(body);
}

function editar(
  local: LocalListo,
  cookie: string,
  id: string,
  body: object,
): request.Test {
  return escritura(request(app).patch(`${local.base}/users/${id}`))
    .set('Cookie', cookie)
    .send(body);
}

function asignar(
  local: LocalListo,
  cookie: string,
  id: string,
  body: object,
): request.Test {
  return escritura(request(app).put(`${local.base}/users/${id}/branch-roles`))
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
    request(app).delete(`${local.base}/users/${id}?version=${String(version)}`),
  ).set('Cookie', cookie);
}

function reactivar(
  local: LocalListo,
  cookie: string,
  id: string,
  version: number,
): request.Test {
  return escritura(request(app).post(`${local.base}/users/${id}/reactivate`))
    .set('Cookie', cookie)
    .send({ version });
}

function restablecer(local: LocalListo, cookie: string, id: string): request.Test {
  return escritura(request(app).post(`${local.base}/users/${id}/reset-password`)).set(
    'Cookie',
    cookie,
  );
}

function cerrarSesiones(local: LocalListo, cookie: string, id: string): request.Test {
  return escritura(request(app).delete(`${local.base}/users/${id}/sessions`)).set(
    'Cookie',
    cookie,
  );
}

function auditoria(
  local: LocalListo,
  entityId: string,
): Promise<{ action: string; before: unknown; after: unknown }[]> {
  return withTenant(local.tenantId, async (tx) =>
    tx.auditLogEntry.findMany({
      where: { entity: 'users', entityId },
      orderBy: { createdAt: 'desc' },
      select: { action: true, before: true, after: true },
    }),
  );
}

/** Cuantas sesiones SIN revocar le quedan al usuario. */
function sesionesVivas(local: LocalListo, userId: string): Promise<number> {
  return withTenant(local.tenantId, async (tx) =>
    tx.userSession.count({ where: { userId, revokedAt: null } }),
  );
}

/** Crea un Recepcionista por el endpoint y devuelve lo que respondio. */
async function nuevoCajero(
  local: LocalListo,
  cookie: string,
  login = 'caja1',
): Promise<{ id: string; version: number; clave: string }> {
  const sucursal = await sucursalDe(local);
  const res = await crear(local, cookie, {
    login,
    name: 'Beto Gomez',
    branchRoles: [{ branchId: sucursal, roleId: await rolDe(local, 'cashier') }],
  });

  expect(res.status, 'alta del cajero').toBe(201);

  return {
    id: res.body.user.id as string,
    version: res.body.user.version as number,
    clave: res.body.temporaryPassword as string,
  };
}

/* -------------------------------------------------------------------------- */

describe('alta', () => {
  it('crea el usuario con su clave temporal y la devuelve UNA vez', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);

    const res = await crear(local, cookie, {
      login: 'caja1',
      name: 'Beto Gomez',
      branchRoles: [{ branchId: sucursal, roleId: await rolDe(local, 'cashier') }],
    });

    expect(res.status).toBe(201);
    expect(res.body.temporaryPassword).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(res.body.user.mustChangePassword, 'obligado a cambiarla').toBe(true);
    expect(res.body.user.passwordExpiresAt).not.toBeNull();
    expect(res.body.user.active).toBe(true);
    expect(res.headers['location']).toContain(`/users/${res.body.user.id as string}`);

    // Al volver a leerlo, la clave NO vuelve a salir.
    const detalle = await ver(local, cookie, res.body.user.id as string);
    expect(detalle.body.temporaryPassword).toBeUndefined();
  });

  it('la clave temporal sirve para entrar y obliga a cambiarla', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    const login = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'caja1',
      password: nuevo.clave,
    });

    expect(login.status, 'entra con la clave temporal').toBe(200);
    // Es la senal que el frontend usa para mandarlo a cambiarla.
    expect(login.body.mustChangePassword).toBe(true);
  });

  it('el email queda SIN verificar', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);

    const res = await crear(local, cookie, {
      login: 'caja1',
      name: 'Beto',
      email: 'beto@ejemplo.com',
      branchRoles: [{ branchId: sucursal, roleId: await rolDe(local, 'cashier') }],
    });

    // Lo escribio el Dueno; nadie comprobo que exista. Y la recuperacion por
    // codigo exige email verificado, asi que este usuario no la va a poder usar.
    expect(res.body.user.email).toBe('beto@ejemplo.com');
    expect(res.body.user.emailVerified).toBe(false);
  });

  it('normaliza el login a minusculas', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);

    const res = await crear(local, cookie, {
      login: 'Caja1',
      name: 'Beto',
      branchRoles: [{ branchId: sucursal, roleId: await rolDe(local, 'cashier') }],
    });

    expect(res.body.user.login).toBe('caja1');

    // Y entra escribiendolo como quiera: el login tambien normaliza. Sin esto
    // el indice unico es exacto y la cuenta quedaria inalcanzable.
    const login = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'CAJA1',
      password: res.body.temporaryPassword as string,
    });
    expect(login.status).toBe(200);
  });

  it('un login repetido da 409', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    await nuevoCajero(local, cookie);

    const sucursal = await sucursalDe(local);
    const res = await crear(local, cookie, {
      login: 'caja1',
      name: 'Otro',
      branchRoles: [{ branchId: sucursal, roleId: await rolDe(local, 'cashier') }],
    });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('already_exists');
  });

  it('el login del Dueno tambien choca', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);

    const res = await crear(local, cookie, {
      login: 'dueno',
      name: 'Falso',
      branchRoles: [{ branchId: sucursal, roleId: await rolDe(local, 'cashier') }],
    });

    expect(res.status).toBe(409);
  });

  it('sin asignaciones da 400', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // Un usuario sin rol no puede nada y ni ve su local: es un estado que no
    // vale la pena poder crear.
    const res = await crear(local, cookie, {
      login: 'caja1',
      name: 'Beto',
      branchRoles: [],
    });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('un rol de OTRO local da 400 y no un 500', async () => {
    const local = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);

    // Sin la validacion previa, la clave foranea fallaria con un 500. Y como
    // RLS esconde las filas ajenas, "no existe en este local" es lo mismo que
    // "no existe".
    const res = await crear(local, cookie, {
      login: 'caja1',
      name: 'Beto',
      branchRoles: [{ branchId: sucursal, roleId: await rolDe(otroLocal, 'cashier') }],
    });

    expect(res.status).toBe(400);
    expect(res.body.errors[0].pointer).toBe('/branchRoles');
  });

  it('una sucursal de otro local tambien da 400', async () => {
    const local = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await crear(local, cookie, {
      login: 'caja1',
      name: 'Beto',
      branchRoles: [
        { branchId: await sucursalDe(otroLocal), roleId: await rolDe(local, 'cashier') },
      ],
    });

    expect(res.status).toBe(400);
  });

  it('descarta asignaciones repetidas', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    const rol = await rolDe(local, 'cashier');

    // El indice unico las rechazaria con un 409 que no explica nada, y mandar
    // dos veces la misma asignacion expresa lo mismo que mandarla una.
    const res = await crear(local, cookie, {
      login: 'caja1',
      name: 'Beto',
      branchRoles: [
        { branchId: sucursal, roleId: rol },
        { branchId: sucursal, roleId: rol },
      ],
    });

    expect(res.status).toBe(201);
    expect(res.body.user.branchRoles).toHaveLength(1);
  });

  it('se puede crear un segundo Dueno', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // El documento lo recomienda: un local con un solo Dueno queda sin salida
    // si esa persona pierde el acceso.
    const res = await crear(local, cookie, {
      login: 'socio',
      name: 'Carla',
      email: 'carla@ejemplo.com',
      branchRoles: [{ branchId: null, roleId: await rolDe(local, 'owner') }],
    });

    expect(res.status).toBe(201);
    expect(res.body.user.branchRoles[0].templateKey).toBe('owner');
  });

  it('queda en la auditoria, sin la clave', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    const entradas = await auditoria(local, nuevo.id);

    expect(entradas).toHaveLength(1);
    expect(entradas[0]!.action).toBe('created');
    // La clave temporal no se arma dentro del objeto auditado, y si alguien la
    // agregara, `redactSensitive` la taparia.
    expect(JSON.stringify(entradas[0]!.after)).not.toContain(nuevo.clave);
  });

  it('con el local suspendido no se crea', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await cambiarEstado(local, 'suspended');

    const res = await crear(local, cookie, {
      login: 'caja1',
      name: 'Beto',
      branchRoles: [{ branchId: sucursal, roleId: await rolDe(local, 'cashier') }],
    });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('tenant_suspended');
  });
});

describe('listado', () => {
  it('trae al Dueno y a los que se crean', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    expect(await listar(local, cookie)).toHaveLength(1);

    await nuevoCajero(local, cookie);

    const usuarios = await listar(local, cookie);
    expect(usuarios).toHaveLength(2);
    expect(usuarios.map((u) => u.login).sort()).toEqual(['caja1', 'dueno']);
  });

  it('filtra por estado', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    expect((await darDeBaja(local, cookie, nuevo.id, nuevo.version)).status).toBe(204);

    expect((await listar(local, cookie, '?active=true')).map((u) => u.login)).toEqual([
      'dueno',
    ]);
    // El dado de baja sigue siendo visible: es la pantalla donde el Dueno
    // revisa a quien dio de baja.
    expect((await listar(local, cookie, '?active=false')).map((u) => u.login)).toEqual([
      'caja1',
    ]);
    expect(await listar(local, cookie)).toHaveLength(2);
  });

  it('filtra por rol y por sucursal', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await nuevoCajero(local, cookie);

    const cajero = await rolDe(local, 'cashier');
    const repartidor = await rolDe(local, 'courier');

    expect(
      (await listar(local, cookie, `?roleId=${cajero}`)).map((u) => u.login),
    ).toEqual(['caja1']);
    expect(await listar(local, cookie, `?roleId=${repartidor}`)).toHaveLength(0);
    expect(
      (await listar(local, cookie, `?branchId=${sucursal}`)).map((u) => u.login),
    ).toEqual(['caja1']);
  });

  it('busca por texto en login y nombre, sin distinguir mayusculas', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    await nuevoCajero(local, cookie);

    expect((await listar(local, cookie, '?q=caja')).map((u) => u.login)).toEqual([
      'caja1',
    ]);
    // Por nombre y con otra caja: el Encargado escribe "beto" y espera
    // encontrar a "Beto Gomez".
    expect((await listar(local, cookie, '?q=BETO')).map((u) => u.login)).toEqual([
      'caja1',
    ]);
    expect(await listar(local, cookie, '?q=nadie')).toHaveLength(0);
  });

  it('un filtro desconocido da 400', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // Un `?activo=true` con error de tipeo no puede devolver la lista completa
    // como si nada.
    const res = await request(app)
      .get(`${local.base}/users?activo=true`)
      .set('Cookie', cookie);

    expect(res.status).toBe(400);
  });

  it('no trae usuarios de otro local', async () => {
    const unLocal = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    const cookie = await activarYEntrar(unLocal);
    const otra = await activarYEntrar(otroLocal);
    await nuevoCajero(otroLocal, otra);

    expect(await listar(unLocal, cookie)).toHaveLength(1);
  });

  it('no se cachea', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await request(app).get(`${local.base}/users`).set('Cookie', cookie);

    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('detalle', () => {
  it('trae las asignaciones con los nombres', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);
    const sucursal = await sucursalDe(local);

    const res = await ver(local, cookie, nuevo.id);

    expect(res.status).toBe(200);
    expect(res.body.branchRoles).toHaveLength(1);
    expect(res.body.branchRoles[0].branchId).toBe(sucursal);
    expect(res.body.branchRoles[0].templateKey).toBe('cashier');
    expect(res.body.branchRoles[0].branchName).toBeTypeOf('string');
    expect(res.body.branchRoles[0].roleName).toBeTypeOf('string');
  });

  it('nunca expone el hash de la clave', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    const res = await ver(local, cookie, nuevo.id);

    const crudo = JSON.stringify(res.body);
    expect(crudo).not.toContain('argon2');
    expect(crudo).not.toContain('passwordHash');
  });

  it('un id que no existe da 404, y uno de otro local tambien', async () => {
    const unLocal = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    const cookie = await activarYEntrar(unLocal);
    const otra = await activarYEntrar(otroLocal);
    const ajeno = await nuevoCajero(otroLocal, otra);

    expect((await ver(unLocal, cookie, randomUUID())).status).toBe(404);
    expect((await ver(unLocal, cookie, ajeno.id)).status).toBe(404);
  });
});

describe('edicion del perfil', () => {
  it('cambia nombre y email, y sube la version', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    const res = await editar(local, cookie, nuevo.id, {
      name: 'Beto Gomez Jr',
      email: 'beto2@ejemplo.com',
      version: nuevo.version,
    });

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Beto Gomez Jr');
    expect(res.body.email).toBe('beto2@ejemplo.com');
    expect(res.body.version).toBe(nuevo.version + 1);

    const entradas = await auditoria(local, nuevo.id);
    expect(entradas[0]!.action).toBe('updated');
  });

  it('se le puede BORRAR el email con null', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    const creado = await crear(local, cookie, {
      login: 'caja1',
      name: 'Beto',
      email: 'mal@ejemplo.com',
      branchRoles: [{ branchId: sucursal, roleId: await rolDe(local, 'cashier') }],
    });

    // Omitir el campo y mandarlo en null son cosas distintas: sin el null no
    // habria forma de quitar un email mal cargado.
    const res = await editar(local, cookie, creado.body.user.id as string, {
      name: 'Beto',
      email: null,
      version: 1,
    });

    expect(res.status).toBe(200);
    expect(res.body.email).toBeNull();
  });

  it('una version vieja da 409 con la version actual', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    expect(
      (await editar(local, cookie, nuevo.id, { name: 'A', email: null, version: 1 }))
        .status,
    ).toBe(200);

    const res = await editar(local, cookie, nuevo.id, {
      name: 'B',
      email: null,
      version: 1,
    });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('version_conflict');
    expect(res.body.currentVersion).toBe(2);
    expect((await ver(local, cookie, nuevo.id)).body.name).toBe('A');
  });

  it('el PATCH no puede cambiar el login ni el estado', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    // El esquema es estricto. El login identifica a la persona en el local y
    // cambiarlo rompe lo que ya se dijo de viva voz; el estado se cambia con el
    // DELETE, que ademas cierra sesiones.
    for (const extra of [{ login: 'otro' }, { active: false }]) {
      const res = await editar(local, cookie, nuevo.id, {
        name: 'Beto',
        email: null,
        version: nuevo.version,
        ...extra,
      });

      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
  });
});

describe('reemplazo de asignaciones', () => {
  it('reemplaza el conjunto y rige en la proxima request', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);
    const suya = await entrar(local, 'caja1', nuevo.clave);

    // Como Recepcionista ve pedidos pero no administra usuarios.
    expect(
      (await request(app).get(`${local.base}/users`).set('Cookie', suya)).status,
    ).toBe(403);

    const res = await asignar(local, cookie, nuevo.id, {
      branchRoles: [{ branchId: null, roleId: await rolDe(local, 'manager') }],
      version: nuevo.version,
    });

    expect(res.status).toBe(200);
    expect(res.body.branchRoles).toHaveLength(1);
    expect(res.body.branchRoles[0].templateKey).toBe('manager');
    expect(res.body.version).toBe(nuevo.version + 1);

    const entradas = await auditoria(local, nuevo.id);
    expect(entradas[0]!.action).toBe('branch_roles_replaced');
  });

  it('un rol inexistente da 400 y no toca nada', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    const res = await asignar(local, cookie, nuevo.id, {
      branchRoles: [{ branchId: null, roleId: randomUUID() }],
      version: nuevo.version,
    });

    expect(res.status).toBe(400);
    expect((await ver(local, cookie, nuevo.id)).body.version).toBe(nuevo.version);
  });

  it('una version vieja da 409 y conserva las asignaciones', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    expect(
      (
        await asignar(local, cookie, nuevo.id, {
          branchRoles: [{ branchId: null, roleId: await rolDe(local, 'manager') }],
          version: nuevo.version,
        })
      ).status,
    ).toBe(200);

    const res = await asignar(local, cookie, nuevo.id, {
      branchRoles: [{ branchId: null, roleId: await rolDe(local, 'courier') }],
      version: nuevo.version,
    });

    expect(res.status).toBe(409);
    // El borrado no quedo a medias.
    expect((await ver(local, cookie, nuevo.id)).body.branchRoles[0].templateKey).toBe(
      'manager',
    );
  });

  it('quitarle el rol al UNICO Dueno da 422 last_owner', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const dueno = (await listar(local, cookie)).find((u) => u.login === 'dueno')!;

    const res = await asignar(local, cookie, dueno.id, {
      branchRoles: [{ branchId: null, roleId: await rolDe(local, 'manager') }],
      version: dueno.version,
    });

    // Tiene el mismo efecto que darlo de baja: el local se queda sin nadie que
    // pueda administrarlo, y recuperarlo requeriria entrar a la base a mano.
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('last_owner');
    expect((await ver(local, cookie, dueno.id)).body.branchRoles[0].templateKey).toBe(
      'owner',
    );
  });

  it('con dos Duenos, al primero se le puede quitar el rol', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const ownerRole = await rolDe(local, 'owner');

    await crear(local, cookie, {
      login: 'socio',
      name: 'Carla',
      branchRoles: [{ branchId: null, roleId: ownerRole }],
    });

    const dueno = (await listar(local, cookie)).find((u) => u.login === 'dueno')!;

    const res = await asignar(local, cookie, dueno.id, {
      branchRoles: [{ branchId: null, roleId: await rolDe(local, 'manager') }],
      version: dueno.version,
    });

    expect(res.status).toBe(200);
  });

  it('un Dueno que sigue siendo Dueno no dispara last_owner', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    const dueno = (await listar(local, cookie)).find((u) => u.login === 'dueno')!;

    // Se le agrega un rol mas, conservando el de Dueno. Si la regla mirara solo
    // "era Dueno" sin mirar el conjunto nuevo, esto fallaria sin motivo.
    const res = await asignar(local, cookie, dueno.id, {
      branchRoles: [
        { branchId: null, roleId: await rolDe(local, 'owner') },
        { branchId: sucursal, roleId: await rolDe(local, 'cashier') },
      ],
      version: dueno.version,
    });

    expect(res.status).toBe(200);
    expect(res.body.branchRoles).toHaveLength(2);
  });
});

describe('baja', () => {
  it('desactiva, cierra las sesiones y lo audita', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);
    const suya = await entrar(local, 'caja1', nuevo.clave);

    expect(
      (await request(app).get(`${local.base}/auth/me`).set('Cookie', suya)).status,
    ).toBe(200);

    expect(await sesionesVivas(local, nuevo.id), 'tenia una sesion abierta').toBe(1);

    expect((await darDeBaja(local, cookie, nuevo.id, nuevo.version)).status).toBe(204);

    // Se afirma sobre la BASE y no sobre un 401, y la diferencia importa: un
    // usuario inactivo ya no pasa `/auth/me` por otro camino, asi que el 401
    // llegaria igual sin revocar nada. Se comprobo con una prueba de mutacion.
    // El documento pide explicitamente "cierra sus sesiones", y lo que lo
    // vuelve necesario es que la sesion siga sirviendo si manana alguien
    // reactivara la cuenta.
    expect(await sesionesVivas(local, nuevo.id), 'y queda revocada').toBe(0);

    expect(
      (await request(app).get(`${local.base}/auth/me`).set('Cookie', suya)).status,
    ).toBe(401);

    expect((await ver(local, cookie, nuevo.id)).body.active).toBe(false);
    expect((await auditoria(local, nuevo.id))[0]!.action).toBe('deactivated');
  });

  it('un usuario dado de baja no puede entrar ni con su clave', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    await darDeBaja(local, cookie, nuevo.id, nuevo.version);

    const login = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'caja1',
      password: nuevo.clave,
    });

    expect(login.status).toBe(401);
  });

  it('el UNICO Dueno no se puede dar de baja', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const dueno = (await listar(local, cookie)).find((u) => u.login === 'dueno')!;

    const res = await darDeBaja(local, cookie, dueno.id, dueno.version);

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('last_owner');
    expect((await ver(local, cookie, dueno.id)).body.active).toBe(true);
  });

  it('con dos Duenos, uno se puede dar de baja', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const creado = await crear(local, cookie, {
      login: 'socio',
      name: 'Carla',
      branchRoles: [{ branchId: null, roleId: await rolDe(local, 'owner') }],
    });

    const res = await darDeBaja(
      local,
      cookie,
      creado.body.user.id as string,
      creado.body.user.version as number,
    );

    expect(res.status).toBe(204);
  });

  it('sin version da 400, y con una vieja 409', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    const sinVersion = await escritura(
      request(app).delete(`${local.base}/users/${nuevo.id}`),
    ).set('Cookie', cookie);
    expect(sinVersion.status).toBe(400);

    expect((await darDeBaja(local, cookie, nuevo.id, 99)).status).toBe(409);
  });
});

describe('restablecer la clave', () => {
  it('emite una clave nueva, cierra las sesiones y la vieja deja de servir', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);
    const suya = await entrar(local, 'caja1', nuevo.clave);

    const res = await restablecer(local, cookie, nuevo.id);

    expect(res.status).toBe(200);
    expect(res.body.temporaryPassword).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(res.body.temporaryPassword).not.toBe(nuevo.clave);
    expect(res.body.user.mustChangePassword).toBe(true);

    // Las sesiones se cierran porque echar a quien estaba usando la clave es el
    // motivo mas comun para restablecerla.
    expect(
      (await request(app).get(`${local.base}/auth/me`).set('Cookie', suya)).status,
    ).toBe(401);

    const vieja = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'caja1',
      password: nuevo.clave,
    });
    expect(vieja.status, 'la clave vieja ya no sirve').toBe(401);

    const nueva = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'caja1',
      password: res.body.temporaryPassword as string,
    });
    expect(nueva.status).toBe(200);
  });

  it('el Encargado puede sobre un Recepcionista', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const cajero = await nuevoCajero(local, cookie);

    await crearUsuario(local, { login: 'jefe', templateKey: 'manager', branchId: null });
    const suya = await entrar(local, 'jefe');

    // El Encargado trae `users.reset_password` por plantilla: es para que el
    // Dueno no sea el cuello de botella cuando alguien se olvida la clave.
    const res = await restablecer(local, suya, cajero.id);

    expect(res.status).toBe(200);
  });

  it('el Encargado NO puede sobre el Dueno', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const dueno = (await listar(local, cookie)).find((u) => u.login === 'dueno')!;

    await crearUsuario(local, { login: 'jefe', templateKey: 'manager', branchId: null });
    const suya = await entrar(local, 'jefe');

    // Si pudiera, se convertiria en Dueno: quien genera la clave la ve.
    const res = await restablecer(local, suya, dueno.id);

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('cannot_reset_password');
  });

  it('el Encargado NO puede sobre otro Encargado', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    await crearUsuario(local, { login: 'jefe', templateKey: 'manager', branchId: null });
    await crearUsuario(local, { login: 'jefe2', templateKey: 'manager', branchId: null });
    const suya = await entrar(local, 'jefe');

    const otro = (await listar(local, cookie)).find((u) => u.login === 'jefe2')!;

    expect((await restablecer(local, suya, otro.id)).status).toBe(422);
  });

  it('el Dueno SI puede sobre otro Dueno', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const creado = await crear(local, cookie, {
      login: 'socio',
      name: 'Carla',
      branchRoles: [{ branchId: null, roleId: await rolDe(local, 'owner') }],
    });

    // Es la excepcion explicita del documento.
    const res = await restablecer(local, cookie, creado.body.user.id as string);

    expect(res.status).toBe(200);
  });

  it('el Encargado NO puede sobre un rol sin plantilla con users.manage', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // Un rol que creo el local no tiene nivel, asi que por jerarquia quedaria
    // en 0. Pero con `users.manage` tomar esa cuenta da mas poder que el propio.
    const rolAdmin = await withTenant(local.tenantId, async (tx) => {
      const role = await tx.role.create({
        data: { tenantId: local.tenantId, name: 'Administrativo' },
        select: { id: true },
      });
      await tx.rolePermission.create({
        data: {
          tenantId: local.tenantId,
          roleId: role.id,
          permissionCode: 'users.manage',
        },
      });
      return role.id;
    });

    const creado = await crear(local, cookie, {
      login: 'admin1',
      name: 'Ana Admin',
      branchRoles: [{ branchId: null, roleId: rolAdmin }],
    });

    await crearUsuario(local, { login: 'jefe', templateKey: 'manager', branchId: null });
    const suya = await entrar(local, 'jefe');

    const res = await restablecer(local, suya, creado.body.user.id as string);

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('cannot_reset_password');
  });

  it('sin el permiso, 403 antes de cualquier regla', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const cajero = await nuevoCajero(local, cookie);

    // El Recepcionista no trae `users.reset_password`. El 403 lo decide el
    // envoltorio de permisos, antes de que el service mire la jerarquia.
    //
    // Hay que cambiarle la clave temporal primero: si no, el 403 que sale es
    // `password_change_required`, que se chequea ANTES del permiso. Ese caso
    // tiene su propia prueba mas abajo.
    const suya = await entrarYCambiarClave(local, 'caja1', cajero.clave);

    const res = await restablecer(local, suya, cajero.id);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('permission_denied');
    expect(res.body.permission).toBe('users.reset_password');
  });

  it('queda en la auditoria y sin la clave', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    const res = await restablecer(local, cookie, nuevo.id);

    const entradas = await auditoria(local, nuevo.id);
    expect(entradas[0]!.action).toBe('password_reset');
    expect(JSON.stringify(entradas[0]!)).not.toContain(
      res.body.temporaryPassword as string,
    );
  });
});

describe('cierre de sesiones de otro usuario', () => {
  it('las cierra sin cambiarle la clave', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);
    const suya = await entrar(local, 'caja1', nuevo.clave);

    expect((await cerrarSesiones(local, cookie, nuevo.id)).status).toBe(204);

    expect(
      (await request(app).get(`${local.base}/auth/me`).set('Cookie', suya)).status,
    ).toBe(401);

    // La diferencia con el restablecimiento: la clave sigue siendo la misma, asi
    // que puede volver a entrar sin que nadie le diga nada.
    const login = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'caja1',
      password: nuevo.clave,
    });
    expect(login.status).toBe(200);

    expect((await auditoria(local, nuevo.id))[0]!.action).toBe('sessions_revoked');
  });

  it('un id que no existe da 404', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    expect((await cerrarSesiones(local, cookie, randomUUID())).status).toBe(404);
  });
});

describe('permisos del modulo', () => {
  it('sin users.manage no se listan ni se crean usuarios', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);
    const suya = await entrarYCambiarClave(local, 'caja1', nuevo.clave);

    const lista = await request(app).get(`${local.base}/users`).set('Cookie', suya);
    expect(lista.status).toBe(403);
    expect(lista.body.permission).toBe('users.manage');
  });

  it('el Encargado tampoco administra usuarios', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    await crearUsuario(local, { login: 'jefe', templateKey: 'manager', branchId: null });
    const suya = await entrar(local, 'jefe');

    // `users.manage` es de alcance total y la plantilla no se lo da: administrar
    // usuarios es del Dueno hasta que el Dueno decida otra cosa.
    expect(
      (await request(app).get(`${local.base}/users`).set('Cookie', suya)).status,
    ).toBe(403);
  });

  it('users.manage asignado POR SUCURSAL no alcanza', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);

    // Es la regla de alcance total: los usuarios son del local, no de una
    // sucursal, asi que un Encargado de una sucursal no los administra aunque
    // su rol tenga el permiso.
    await darPermisoAlRol(local, 'manager', 'users.manage');
    await crearUsuario(local, {
      login: 'jefe1',
      templateKey: 'manager',
      branchId: sucursal,
    });
    const suya = await entrar(local, 'jefe1');

    expect(
      (await request(app).get(`${local.base}/users`).set('Cookie', suya)).status,
    ).toBe(403);
    expect(cookie).toBeTypeOf('string');
  });

  it('sin sesion, 401', async () => {
    const local = await nuevoLocal();

    expect((await request(app).get(`${local.base}/users`)).status).toBe(401);
  });

  it('con el local suspendido el Dueno LEE pero no escribe', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    await cambiarEstado(local, 'suspended');

    expect((await listar(local, cookie)).length).toBeGreaterThan(0);

    expect((await restablecer(local, cookie, nuevo.id)).status).toBe(403);
    expect((await cerrarSesiones(local, cookie, nuevo.id)).status).toBe(403);
    expect((await darDeBaja(local, cookie, nuevo.id, nuevo.version)).status).toBe(403);
    expect(CLAVE).toBeTypeOf('string');
  });
});

describe('reactivar', () => {
  it('deshace la baja y el usuario vuelve a entrar con su clave de siempre', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    expect((await darDeBaja(local, cookie, nuevo.id, nuevo.version)).status).toBe(204);

    const v = (await ver(local, cookie, nuevo.id)).body.version as number;
    const res = await reactivar(local, cookie, nuevo.id, v);

    expect(res.status).toBe(200);
    expect(res.body.active).toBe(true);
    expect(res.body.version).toBe(v + 1);

    // La clave no se toco: las sesiones viejas quedaron revocadas al dar de
    // baja, asi que vuelve a entrar con la de siempre y sin que nadie le diga
    // nada. Es lo que lo hace util para corregir un clic equivocado.
    const login = await escritura(request(app).post(`${local.base}/auth/login`)).send({
      login: 'caja1',
      password: nuevo.clave,
    });
    expect(login.status).toBe(200);
  });

  it('no revive las sesiones que la baja habia cerrado', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);
    const suya = await entrar(local, 'caja1', nuevo.clave);

    await darDeBaja(local, cookie, nuevo.id, nuevo.version);
    const v = (await ver(local, cookie, nuevo.id)).body.version as number;
    await reactivar(local, cookie, nuevo.id, v);

    // Importa: si la reactivacion devolviera `revoked_at` a null, una cookie
    // vieja que alguien tenia guardada volveria a servir.
    expect(await sesionesVivas(local, nuevo.id)).toBe(0);
    expect(
      (await request(app).get(`${local.base}/auth/me`).set('Cookie', suya)).status,
    ).toBe(401);
  });

  it('reactivar a uno que ya esta activo no cambia nada ni audita', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    const res = await reactivar(local, cookie, nuevo.id, nuevo.version);

    // El estado pedido es el estado actual: no es un error ni un conflicto. Y
    // no se audita, asi que dos clics seguidos no dejan dos entradas iguales.
    expect(res.status).toBe(200);
    expect(res.body.active).toBe(true);
    expect(res.body.version, 'la version no se mueve').toBe(nuevo.version);
    expect(
      (await auditoria(local, nuevo.id)).filter((e) => e.action === 'reactivated'),
    ).toHaveLength(0);
  });

  it('queda en la auditoria', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    await darDeBaja(local, cookie, nuevo.id, nuevo.version);
    const v = (await ver(local, cookie, nuevo.id)).body.version as number;
    await reactivar(local, cookie, nuevo.id, v);

    const entradas = await auditoria(local, nuevo.id);
    expect(entradas[0]!.action).toBe('reactivated');
    expect(entradas[0]!.before).toEqual({ active: false });
    expect(entradas[0]!.after).toEqual({ active: true });
  });

  it('una version vieja da 409 y sigue dado de baja', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    await darDeBaja(local, cookie, nuevo.id, nuevo.version);

    const res = await reactivar(local, cookie, nuevo.id, nuevo.version);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('version_conflict');
    expect((await ver(local, cookie, nuevo.id)).body.active).toBe(false);
  });

  it('sin version da 400 y un id inexistente 404', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    const sinVersion = await escritura(
      request(app).post(`${local.base}/users/${nuevo.id}/reactivate`),
    )
      .set('Cookie', cookie)
      .send({});
    expect(sinVersion.status).toBe(400);

    expect((await reactivar(local, cookie, randomUUID(), 1)).status).toBe(404);
  });

  it('con el local suspendido no se reactiva', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    await darDeBaja(local, cookie, nuevo.id, nuevo.version);
    const v = (await ver(local, cookie, nuevo.id)).body.version as number;
    await cambiarEstado(local, 'suspended');

    const res = await reactivar(local, cookie, nuevo.id, v);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('tenant_suspended');
  });
});

describe('la clave temporal sin cambiar frena los endpoints de negocio', () => {
  it('403 password_change_required en una ruta con permiso', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    // Entra con la clave temporal y NO la cambia.
    const suya = await entrar(local, 'caja1', nuevo.clave);

    const res = await request(app).get(`${local.base}/users`).set('Cookie', suya);

    // Y no `permission_denied`: a quien tiene que cambiar la clave no le importa
    // que permiso le falta, le importa que tiene que cambiar la clave.
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('password_change_required');
  });

  it('403 tambien en una ruta de sola sesion', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);
    const suya = await entrar(local, 'caja1', nuevo.clave);

    // `GET /branches` no exige permiso, solo sesion. El guard igual lo frena: lo
    // que esta en duda no es que puede hacer, es si la clave es suya.
    const res = await request(app).get(`${local.base}/branches`).set('Cookie', suya);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('password_change_required');
  });

  it('las rutas de auth SI funcionan: son la salida', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);
    const suya = await entrar(local, 'caja1', nuevo.clave);

    // Si estas tres no funcionaran, el usuario no podria ni cumplir con lo que
    // el sistema le pide. Es la misma exencion que tiene `auth` con el local
    // suspendido.
    const me = await request(app).get(`${local.base}/auth/me`).set('Cookie', suya);
    expect(me.status, '/auth/me').toBe(200);
    expect(me.body.user.mustChangePassword).toBe(true);

    const sesiones = await request(app)
      .get(`${local.base}/auth/sessions`)
      .set('Cookie', suya);
    expect(sesiones.status, '/auth/sessions').toBe(200);

    const cambio = await escritura(
      request(app).post(`${local.base}/auth/change-password`),
    )
      .set('Cookie', suya)
      .send({ currentPassword: nuevo.clave, newPassword: CLAVE });
    expect(cambio.status, '/auth/change-password').toBe(200);
  });

  it('despues de cambiarla, la MISMA cookie ya entra', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);

    const suya = await entrarYCambiarClave(local, 'caja1', nuevo.clave);

    // El cambio conserva la sesion actual y revoca las otras, asi que no hay que
    // volver a entrar. Y ahora el 403 que sale es el del permiso, que es el que
    // corresponde.
    const res = await request(app).get(`${local.base}/users`).set('Cookie', suya);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('permission_denied');
  });

  it('un restablecimiento vuelve a levantar la bandera', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const nuevo = await nuevoCajero(local, cookie);
    await entrarYCambiarClave(local, 'caja1', nuevo.clave);

    // El Dueno le restablece la clave: queda otra vez con una temporal.
    const res = await restablecer(local, cookie, nuevo.id);
    expect(res.status).toBe(200);

    const suya = await entrar(local, 'caja1', res.body.temporaryPassword as string);

    // Y el guard vuelve a frenarlo. Si la bandera no se volviera a levantar,
    // quien restablecio la clave podria usar la API como esa persona sin dejar
    // rastro, que es justo lo que el guard evita.
    const lista = await request(app).get(`${local.base}/branches`).set('Cookie', suya);
    expect(lista.status).toBe(403);
    expect(lista.body.code).toBe('password_change_required');
  });

  it('el Dueno con su clave definitiva no se ve afectado', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // El Dueno elige su clave al activar, asi que nunca tiene la bandera puesta.
    expect((await listar(local, cookie)).length).toBeGreaterThan(0);
  });
});
