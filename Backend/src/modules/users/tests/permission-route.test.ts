import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { disconnectDatabase } from '../../../shared/db/index.js';

import {
  activarYEntrar,
  app,
  cambiarEstado,
  crearUsuario,
  darPermisoAlRol,
  entrar,
  type LocalListo,
  nuevoLocal,
  sucursalDe,
} from './helpers.js';

/**
 * El envoltorio que verifica permisos.
 *
 * Es la pieza de la que dependen todos los endpoints de la fase 2 en adelante,
 * asi que se prueba contra la base real, con los roles que salen de la
 * plantilla y sesiones abiertas por el login de verdad.
 *
 * Las rutas son de prueba (`/prueba/...`, en `helpers.ts`): lo que se verifica
 * es el envoltorio frente a cada combinacion de rol, permiso y sucursal, no un
 * endpoint concreto. Es el criterio de `tests/integration/route-context.test.ts`.
 *
 * docs/Backend: "Autorizacion" y "Permisos por defecto de cada rol".
 */

afterAll(async () => {
  await disconnectDatabase();
});

function pedir(
  local: LocalListo,
  ruta: string,
  cookie?: string,
  branchId?: string,
): request.Test {
  const req = request(app).get(
    `${local.base}/prueba/${ruta}${branchId === undefined ? '' : `?branchId=${branchId}`}`,
  );

  return cookie === undefined ? req : req.set('Cookie', cookie);
}

describe('sin sesion', () => {
  it('da 401 y no 403: primero hay que saber quien es', async () => {
    const local = await nuevoLocal();

    const res = await pedir(local, 'roles');

    expect(res.status).toBe(401);
    // Importa que NO sea 403: un 403 le diria a un desconocido que la ruta
    // existe y que lo unico que le falta es un permiso.
    expect(res.body.code).toBe('unauthenticated');
  });
});

describe('el Dueno', () => {
  it('pasa en todo, sin filas en role_permissions', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);

    // Los tres permisos son de naturaleza distinta y los tres tienen que
    // conceder: el Dueno los tiene por calculo, a partir de template_key.
    for (const [ruta, branchId] of [
      ['roles', undefined],
      ['pedidos', sucursal],
      ['precios', sucursal],
    ] as const) {
      const res = await pedir(local, ruta, cookie, branchId);

      expect(res.status, `ruta ${ruta}`).toBe(200);
      expect(res.body.isOwner).toBe(true);
      expect(res.body.templateKeys).toEqual(['owner']);
    }
  });

  it('pasa un permiso de alcance total aunque la ruta pida sucursal', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    const sucursal = await sucursalDe(local);

    // El Dueno tiene TODOS los permisos con alcance total, asi que la sucursal
    // no le quita nada. Es la unica excepcion a la regla que prueba el describe
    // de abajo.
    const res = await pedir(local, 'precios', cookie, sucursal);

    expect(res.status).toBe(200);
    expect(res.body.branchId, 'la sucursal igual llega al handler').toBe(sucursal);
  });
});

describe('un rol que no tiene el permiso', () => {
  it('da 403 permission_denied con el permiso que falta', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, {
      login: 'caja1',
      templateKey: 'cashier',
      branchId: sucursal,
    });

    const cookie = await entrar(local, 'caja1');

    // El Recepcionista no tiene roles.manage en la plantilla.
    const res = await pedir(local, 'roles', cookie);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('permission_denied');
    // El permiso que falta va en el cuerpo: es lo que le permite al frontend
    // explicar por que no puede, en vez de mostrar un error generico.
    expect(res.body.permission).toBe('roles.manage');
  });

  it('el repartidor no llega a los pedidos de una sucursal', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, {
      login: 'moto1',
      templateKey: 'courier',
      branchId: sucursal,
    });

    const cookie = await entrar(local, 'moto1');

    // El repartidor SI tiene orders.view, asi que esto pasa: lo que lo limita a
    // sus propias salidas es el filtro del servicio de pedidos (fase 5), no el
    // permiso. Se afirma para que quede claro donde esta cada mitad.
    const res = await pedir(local, 'pedidos', cookie, sucursal);

    expect(res.status).toBe(200);
    expect(res.body.templateKeys).toEqual(['courier']);
  });
});

describe('alcance por sucursal', () => {
  it('el permiso de la sucursal asignada se concede', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, {
      login: 'caja1',
      templateKey: 'cashier',
      branchId: sucursal,
    });

    const cookie = await entrar(local, 'caja1');

    const res = await pedir(local, 'pedidos', cookie, sucursal);

    expect(res.status).toBe(200);
    expect(res.body.branchId).toBe(sucursal);
  });

  it('el de OTRA sucursal no', async () => {
    const local = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    const ajena = await sucursalDe(otroLocal);
    await crearUsuario(local, {
      login: 'caja1',
      templateKey: 'cashier',
      branchId: sucursal,
    });

    const cookie = await entrar(local, 'caja1');

    const res = await pedir(local, 'pedidos', cookie, ajena);

    expect(res.status).toBe(403);
    expect(res.body.permission).toBe('orders.view');
  });

  it('sin branchId no se concede un permiso por sucursal: falla cerrado', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, {
      login: 'caja1',
      templateKey: 'cashier',
      branchId: sucursal,
    });

    const cookie = await entrar(local, 'caja1');

    // No se adivina "la primera sucursal del usuario": eso seria decidir sobre
    // que sucursal escribe sin que la request lo haya dicho.
    const res = await pedir(local, 'pedidos', cookie);

    expect(res.status).toBe(403);
  });

  it('el rol asignado en todas las sucursales vale en cualquiera', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, {
      login: 'jefe',
      templateKey: 'manager',
      branchId: null,
    });

    const cookie = await entrar(local, 'jefe');

    const res = await pedir(local, 'pedidos', cookie, sucursal);

    expect(res.status).toBe(200);
    expect(res.body.templateKeys).toEqual(['manager']);
  });
});

describe('los permisos de alcance total', () => {
  it('no se conceden por sucursal, aunque el rol los tenga', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);

    // Se le da prices.edit al rol del Encargado, que por plantilla no lo trae,
    // y se lo asigna SOLO a una sucursal. Es lo que el Dueno puede hacer
    // editando roles, y la regla dice que igual no alcanza: el precio es unico
    // para el local, asi que un Encargado de una sucursal no puede cambiar lo
    // que ven las demas.
    await darPermisoAlRol(local, 'manager', 'prices.edit');
    await crearUsuario(local, {
      login: 'jefe1',
      templateKey: 'manager',
      branchId: sucursal,
    });

    const cookie = await entrar(local, 'jefe1');

    const res = await pedir(local, 'precios', cookie, sucursal);

    expect(res.status).toBe(403);
    expect(res.body.permission).toBe('prices.edit');
  });

  it('se conceden con el rol asignado en todas las sucursales', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);

    // Mismo permiso, mismo rol: lo unico que cambia es el alcance de la
    // asignacion. Es el par de este describe y de la prueba de arriba.
    await darPermisoAlRol(local, 'manager', 'prices.edit');
    await crearUsuario(local, {
      login: 'jefe2',
      templateKey: 'manager',
      branchId: null,
    });

    const cookie = await entrar(local, 'jefe2');

    const res = await pedir(local, 'precios', cookie);

    expect(res.status).toBe(200);
  });
});

describe('aislamiento entre locales', () => {
  it('la cookie de un local no sirve en otro', async () => {
    const unLocal = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    const cookie = await activarYEntrar(unLocal);
    await activarYEntrar(otroLocal);

    // Es un Dueno con todos los permisos, pero de OTRO local: RLS esconde su
    // sesion, asi que no se distingue de un token inventado.
    const res = await pedir(otroLocal, 'roles', cookie);

    expect(res.status).toBe(401);
  });
});

describe('con el local suspendido', () => {
  it('el Dueno sigue leyendo', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    await cambiarEstado(local, 'suspended');

    // Tiene que poder: la suspension se resuelve pagando, y para eso necesita
    // ver los reportes y exportar sus datos.
    const res = await pedir(local, 'roles', cookie);

    expect(res.status).toBe(200);
  });

  it('el Encargado tambien', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, { login: 'jefe', templateKey: 'manager', branchId: null });
    const cookie = await entrar(local, 'jefe');
    await cambiarEstado(local, 'suspended');

    const res = await pedir(local, 'pedidos', cookie, sucursal);

    expect(res.status).toBe(200);
  });

  it('el Recepcionista no: 403 tenant_suspended', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, {
      login: 'caja1',
      templateKey: 'cashier',
      branchId: sucursal,
    });
    const cookie = await entrar(local, 'caja1');

    // Con el local activo esta misma request da 200: es la prueba de arriba
    // ("el permiso de la sucursal asignada se concede"). Lo unico que cambia es
    // el estado del local.
    await cambiarEstado(local, 'suspended');

    const res = await pedir(local, 'pedidos', cookie, sucursal);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('tenant_suspended');
  });

  it('el repartidor tampoco', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, {
      login: 'moto1',
      templateKey: 'courier',
      branchId: sucursal,
    });
    const cookie = await entrar(local, 'moto1');
    await cambiarEstado(local, 'suspended');

    const res = await pedir(local, 'pedidos', cookie, sucursal);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('tenant_suspended');
  });

  it('a quien le falta el permiso le sigue faltando: gana permission_denied', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, {
      login: 'caja1',
      templateKey: 'cashier',
      branchId: sucursal,
    });
    const cookie = await entrar(local, 'caja1');
    await cambiarEstado(local, 'suspended');

    // El Recepcionista nunca tuvo roles.manage, asi que la suspension no cambia
    // nada para esta ruta. Contestar tenant_suspended le haria creer que
    // resolviendo la deuda podria entrar, y no es cierto.
    const res = await pedir(local, 'roles', cookie);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('permission_denied');
  });

  it('los demas estados no bloquean a nadie', async () => {
    for (const estado of ['active', 'pilot', 'past_due'] as const) {
      const local = await nuevoLocal();
      await activarYEntrar(local);
      const sucursal = await sucursalDe(local);
      await crearUsuario(local, {
        login: 'caja1',
        templateKey: 'cashier',
        branchId: sucursal,
      });
      const cookie = await entrar(local, 'caja1');
      await cambiarEstado(local, estado);

      // past_due es deuda sin suspender: el local sigue operando normalmente,
      // que es justo la diferencia entre los dos estados.
      const res = await pedir(local, 'pedidos', cookie, sucursal);

      expect(res.status, `estado ${estado}`).toBe(200);
    }
  });
});
