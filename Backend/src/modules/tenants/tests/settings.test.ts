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
 * `GET /settings` y `PATCH /settings`.
 *
 * docs/Backend: "Endpoints por modulo" (Local, ajustes, sucursales y medios de
 * pago) y "Convenciones de la API" (Importes).
 */

afterAll(async () => {
  await disconnectDatabase();
});

/** Un cuerpo completo y valido, para partir de ahi en cada prueba. */
function cuerpo(version: number, cambios: object = {}): object {
  return {
    timezone: 'America/Argentina/Buenos_Aires',
    businessDayCutoff: '05:00',
    discountLimitPercent: '10',
    egressLimitAmount: '0',
    egressShiftLimitAmount: '0',
    pendingPaymentOnDeliver: 'warn',
    blockOnInsufficientStock: false,
    blockCloseWithPending: false,
    currency: 'ARS',
    roundTotalTo: 0,
    fixedDeliveryAmount: '0',
    version,
    ...cambios,
  };
}

function leer(local: LocalListo, cookie: string): request.Test {
  return request(app).get(`${local.base}/settings`).set('Cookie', cookie);
}

function guardar(local: LocalListo, cookie: string, body: object): request.Test {
  return escritura(request(app).patch(`${local.base}/settings`))
    .set('Cookie', cookie)
    .send(body);
}

/* -------------------------------------------------------------------------- */

describe('lectura', () => {
  it('trae los valores por defecto del alta', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await leer(local, cookie);

    expect(res.status).toBe(200);
    expect(res.body.timezone).toBe('America/Argentina/Buenos_Aires');
    expect(res.body.businessDayCutoff).toBe('05:00');
    expect(res.body.discountLimitPercent).toBe('10.00');
    // Los dos topes en pesos arrancan en 0 A PROPOSITO: 0 significa que TODO
    // egreso necesita aprobacion, no "sin tope".
    expect(res.body.egressLimitAmount).toBe('0.00');
    expect(res.body.egressShiftLimitAmount).toBe('0.00');
    expect(res.body.pendingPaymentOnDeliver).toBe('warn');
    expect(res.body.version).toBe(1);
  });

  it('los importes salen como string con DOS decimales', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await leer(local, cookie);

    // La convencion de la API. Un frontend que parsea "10" y "10.00" distinto
    // es un bug que aparece una vez cada tanto.
    for (const campo of [
      'discountLimitPercent',
      'egressLimitAmount',
      'egressShiftLimitAmount',
      'fixedDeliveryAmount',
    ]) {
      expect(res.body[campo], campo).toMatch(/^\d+\.\d{2}$/);
    }
  });

  it('trae las preferencias con sus valores por defecto', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await leer(local, cookie);

    expect(res.body.currency).toBe('ARS');
    // Sin redondeo por defecto, misma razon que los topes: un paso inventado
    // cambiaria los totales de un local sin que nadie lo haya decidido.
    expect(res.body.roundTotalTo).toBe(0);
    expect(res.body.fixedDeliveryAmount).toBe('0.00');
  });

  it('solo devuelve los campos declarados', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // Alguien guarda algo que no esta en el contrato, por ejemplo una
    // credencial del bot.
    await withTenant(local.tenantId, async (tx) => {
      await tx.tenantSettings.updateMany({
        data: { settings: { currency: 'ARS', whatsappToken: 'secreto-que-no-sale' } },
      });
    });

    const res = await leer(local, cookie);

    // La lista blanca es lo que implementa el "No incluye credenciales" de la
    // tabla de endpoints: lo que no esta declarado, no sale.
    expect(res.text).not.toContain('secreto-que-no-sale');
    expect(res.body.whatsappToken).toBeUndefined();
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

    // Es "Sesion" en la tabla: sin la moneda ni el corte del dia el frontend no
    // puede ni dibujar la pantalla.
    expect((await leer(local, await entrar(local, 'caja1'))).status).toBe(200);
  });

  it('sin sesion, 401', async () => {
    const local = await nuevoLocal();

    expect((await request(app).get(`${local.base}/settings`)).status).toBe(401);
  });

  it('no se cachea', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    expect((await leer(local, cookie)).headers['cache-control']).toBe('no-store');
  });
});

describe('escritura', () => {
  it('guarda los cambios y sube la version', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const res = await guardar(
      local,
      cookie,
      cuerpo(1, {
        timezone: 'America/Argentina/Cordoba',
        businessDayCutoff: '06:30',
        discountLimitPercent: '15.50',
        egressLimitAmount: '50000',
        egressShiftLimitAmount: '200000.50',
        pendingPaymentOnDeliver: 'block',
        blockOnInsufficientStock: true,
        roundTotalTo: 100,
        fixedDeliveryAmount: '1500',
      }),
    );

    expect(res.status).toBe(200);
    expect(res.body.timezone).toBe('America/Argentina/Cordoba');
    expect(res.body.businessDayCutoff).toBe('06:30');
    expect(res.body.discountLimitPercent).toBe('15.50');
    expect(res.body.egressLimitAmount).toBe('50000.00');
    expect(res.body.egressShiftLimitAmount).toBe('200000.50');
    expect(res.body.pendingPaymentOnDeliver).toBe('block');
    expect(res.body.blockOnInsufficientStock).toBe(true);
    expect(res.body.roundTotalTo).toBe(100);
    expect(res.body.fixedDeliveryAmount).toBe('1500.00');
    expect(res.body.version).toBe(2);
  });

  it('queda en la auditoria con el estado completo', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    await guardar(local, cookie, cuerpo(1, { egressLimitAmount: '50000' }));

    const entradas = await auditoria(local, 'tenant_settings', local.tenantId);

    expect(entradas[0]!.action).toBe('updated');
    // El estado entero y no el delta: el documento pide registrar el tope
    // vigente en cada egreso aprobado, y para reconstruir eso hay que saber
    // cuanto valia el tope en una fecha dada.
    expect(entradas[0]!.before).toMatchObject({ egressLimitAmount: '0.00' });
    expect(entradas[0]!.after).toMatchObject({ egressLimitAmount: '50000.00' });
    // La version no aporta al historial: cambia en cada guardado.
    expect(entradas[0]!.after).not.toHaveProperty('version');
  });

  it('una version vieja da 409 y no cambia nada', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    expect((await guardar(local, cookie, cuerpo(1, { currency: 'USD' }))).status).toBe(
      200,
    );

    const res = await guardar(local, cookie, cuerpo(1, { currency: 'EUR' }));

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('version_conflict');
    expect(res.body.currentVersion).toBe(2);
    expect((await leer(local, cookie)).body.currency).toBe('USD');
  });

  it('sin version da 400', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    const { version: _v, ...sinVersion } = cuerpo(1) as Record<string, unknown>;

    expect((await guardar(local, cookie, sinVersion)).status).toBe(400);
  });

  it('rechaza una zona horaria que no existe', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // Se valida contra `Intl`, que ya sabe que zonas hay: una lista propia
    // quedaria vieja sola.
    //
    // El ejemplo NO es `America/Rosario`: eso existe como alias IANA de
    // Argentina y el primer intento de esta prueba fallo por elegirlo.
    const res = await guardar(local, cookie, cuerpo(1, { timezone: 'America/Rosarito' }));

    expect(res.status).toBe(400);
  });

  it('acepta una zona horaria real de otro pais', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    expect(
      (await guardar(local, cookie, cuerpo(1, { timezone: 'America/Montevideo' })))
        .status,
    ).toBe(200);
  });

  it('rechaza importes mal formados', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    for (const malo of ['-100', '1.234', 'mil', '1,50', '']) {
      const res = await guardar(local, cookie, cuerpo(1, { egressLimitAmount: malo }));
      expect(res.status, malo).toBe(400);
    }
  });

  it('rechaza un porcentaje mayor a 100', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    expect(
      (await guardar(local, cookie, cuerpo(1, { discountLimitPercent: '150' }))).status,
    ).toBe(400);
  });

  it('acepta un tope de descuento de 0', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // El documento dice que el Dueno lo puede bajar "incluso a 0": significa que
    // todo descuento necesita aprobacion.
    const res = await guardar(local, cookie, cuerpo(1, { discountLimitPercent: '0' }));

    expect(res.status).toBe(200);
    expect(res.body.discountLimitPercent).toBe('0.00');
  });

  it('rechaza un paso de redondeo que no esta en la lista', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    for (const malo of [5, 50, -10, 2.5]) {
      expect(
        (await guardar(local, cookie, cuerpo(1, { roundTotalTo: malo }))).status,
      ).toBe(400);
    }
  });

  it('rechaza un campo desconocido', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // Lo que evita que un typo se guarde en silencio en el jsonb y despues
    // nadie entienda por que una preferencia no tiene efecto.
    const res = await guardar(local, cookie, cuerpo(1, { tiempoDePreparacion: 20 }));

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('el PATCH pide el cuerpo COMPLETO', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);

    // Es un reemplazo y no un parche: mandar solo un campo da 400. Asi el
    // cliente no puede borrar sin darse cuenta lo que no mando.
    const res = await guardar(local, cookie, { currency: 'USD', version: 1 });

    expect(res.status).toBe(400);
  });

  it('sin settings.manage no se guarda', async () => {
    const local = await nuevoLocal();
    await activarYEntrar(local);
    await crearUsuario(local, { login: 'jefe', templateKey: 'manager', branchId: null });

    const res = await guardar(local, await entrar(local, 'jefe'), cuerpo(1));

    expect(res.status).toBe(403);
    expect(res.body.permission).toBe('settings.manage');
  });

  it('con el local suspendido se lee pero no se guarda', async () => {
    const local = await nuevoLocal();
    const cookie = await activarYEntrar(local);
    await cambiarEstado(local, 'suspended');

    expect((await leer(local, cookie)).status).toBe(200);

    const res = await guardar(local, cookie, cuerpo(1));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('tenant_suspended');
  });

  it('no afecta los ajustes de otro local', async () => {
    const unLocal = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    const cookie = await activarYEntrar(unLocal);
    const otra = await activarYEntrar(otroLocal);

    await guardar(unLocal, cookie, cuerpo(1, { currency: 'USD' }));

    expect((await leer(otroLocal, otra)).body.currency).toBe('ARS');
  });
});
