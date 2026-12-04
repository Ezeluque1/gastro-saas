import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { disconnectDatabase } from '../../../shared/db/index.js';
import { ALL_PERMISSIONS, PERMISSIONS, TENANT_WIDE_PERMISSIONS } from '../index.js';

import {
  activarYEntrar,
  app,
  crearUsuario,
  entrar,
  type LocalListo,
  nuevoLocal,
  sucursalDe,
} from './helpers.js';

/**
 * `GET /permissions`.
 *
 * El catalogo que el Dueno ve al editar un rol. Es una constante del codigo, no
 * una tabla, asi que lo que importa verificar es que la respuesta sea EL
 * catalogo completo: un permiso que no sale es un permiso que el Dueno no puede
 * otorgar, y eso no se nota hasta que alguien no puede hacer su trabajo.
 *
 * docs/Backend: "Endpoints por modulo" (Usuarios y roles) y "Catalogo inicial
 * de permisos".
 */

afterAll(async () => {
  await disconnectDatabase();
});

interface PermisoVisto {
  readonly code: string;
  readonly description: string;
  readonly tenantWide: boolean;
}

function pedir(local: LocalListo, cookie?: string): request.Test {
  const req = request(app).get(`${local.base}/permissions`);
  return cookie === undefined ? req : req.set('Cookie', cookie);
}

describe('el catalogo', () => {
  it('trae todos los permisos con su descripcion', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await pedir(local, cookie);

    expect(res.status).toBe(200);

    const data = res.body.data as PermisoVisto[];

    // Exactamente el catalogo: ni uno menos (un permiso que no se puede
    // otorgar) ni uno mas (uno que el servidor no reconoce al guardarlo).
    expect(data.map((p) => p.code).sort()).toEqual([...ALL_PERMISSIONS].sort());

    for (const permiso of data) {
      expect(permiso.description, permiso.code).toBe(
        PERMISSIONS[permiso.code as keyof typeof PERMISSIONS],
      );
      expect(permiso.description.length).toBeGreaterThan(0);
    }
  });

  it('marca cuales son de alcance total', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const data = (await pedir(local, cookie)).body.data as PermisoVisto[];

    const marcados = data.filter((p) => p.tenantWide).map((p) => p.code);

    // Es lo que le permite al editor de roles no ofrecer una asignacion por
    // sucursal que despues no concederia nada.
    expect(marcados.sort()).toEqual([...TENANT_WIDE_PERMISSIONS].sort());
    expect(marcados.length).toBeGreaterThan(0);
  });

  it('no se cachea', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await pedir(local, cookie);

    // Un permiso nuevo que el navegador no ve es un permiso que el Dueno no
    // puede otorgar.
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('quien puede leerlo', () => {
  it('sin sesion, 401', async () => {
    const local = await nuevoLocal();

    const res = await pedir(local);

    expect(res.status).toBe(401);
  });

  it('un Recepcionista recibe 403: le falta roles.manage', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    const sucursal = await sucursalDe(local);
    await crearUsuario(local, {
      login: 'caja1',
      templateKey: 'cashier',
      branchId: sucursal,
    });

    const cookie = await entrar(local, 'caja1');

    const res = await pedir(local, cookie);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('permission_denied');
    expect(res.body.permission).toBe('roles.manage');
  });

  it('un Encargado tampoco: la plantilla no le da roles.manage', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    await crearUsuario(local, {
      login: 'jefe',
      templateKey: 'manager',
      branchId: null,
    });

    const cookie = await entrar(local, 'jefe');

    // Esta asignado en TODAS las sucursales, asi que lo que lo frena no es el
    // alcance sino el permiso: administrar roles es solo del Dueno hasta que el
    // Dueno decida otra cosa.
    const res = await pedir(local, cookie);

    expect(res.status).toBe(403);
  });
});
