import { randomUUID } from 'node:crypto';

import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { disconnectDatabase, withTenant } from '../../src/shared/db/index.js';
import {
  errorHandler,
  notFoundHandler,
  requestContext,
  tenantFromSlug,
  tenantRoute,
} from '../../src/shared/http/index.js';
import { seedTenant, type SeededTenant } from '../helpers/seed-tenants.js';

/**
 * El contrato de `tenantRoute` y `sessionRoute`: la respuesta sale DESPUES de
 * que la transaccion se confirma.
 *
 * Esto existe por un bug que solo aparecio en CI. La primera version le pasaba
 * `res` al handler, que escribia la respuesta adentro del callback de la
 * transaccion, o sea antes del commit. El cliente recibia un 200 y su cookie de
 * sesion mientras la transaccion todavia podia fallar, y una consulta inmediata
 * no veia los datos.
 *
 * Localmente pasaba siempre porque el commit era mas rapido que la siguiente
 * consulta; en CI, no.
 *
 * **Que protege de verdad contra la regresion.** No esta prueba: es el TIPO.
 * `TenantContext` no trae `res`, asi que un handler no puede escribir la
 * respuesta ni queriendo, y el compilador lo rechaza. Se intento verificar que
 * esta prueba detectara el bug volviendo a enviar la respuesta dentro de la
 * transaccion, y NO lo detecto: la ventana entre enviar y confirmar es de
 * milisegundos y depende de la maquina, que es justo lo que hacia al bug
 * invisible en local.
 *
 * Lo que si hace esta prueba es afirmar la invariante con una demora real
 * dentro de la transaccion (que lo escrito ya este visible cuando llega la
 * respuesta, y que una transaccion fallida no deje nada ni devuelva un 2xx) y
 * dejar documentado el caso. La demora vive en el handler de la prueba, no en
 * el codigo de produccion.
 *
 * docs/Backend: "Ciclo de una request" (pasos 8 y 9).
 */

let local: SeededTenant;
let app: express.Express;

beforeAll(async () => {
  local = await seedTenant('ruta');
  app = construirApp();
});

afterAll(async () => {
  await disconnectDatabase();
});

/** Marca que el handler de prueba escribe, para poder buscarla despues. */
const MARCA = `ruta-${randomUUID().slice(0, 8)}`;

function construirApp(): express.Express {
  const app = express();
  app.use(requestContext());
  app.use(express.json());

  const rutas = express.Router({ mergeParams: true });

  /**
   * Escribe una fila y DESPUES hace una consulta lenta, todo dentro de la
   * transaccion. Si la respuesta saliera antes del commit, el cliente la
   * recibiria mientras la fila todavia no esta.
   */
  rutas.post(
    '/escribir-lento',
    tenantRoute(async ({ tx, tenant }) => {
      const id = randomUUID();

      await tx.auditLogEntry.create({
        data: {
          id,
          tenantId: tenant.id,
          entity: 'prueba',
          entityId: id,
          action: MARCA,
        },
        select: { id: true },
      });

      // Demora real antes del commit. El cast a texto es necesario: pg_sleep
      // devuelve void y Prisma no sabe deserializarlo.
      await tx.$queryRaw`SELECT pg_sleep(0.4)::text AS x`;

      return { status: 201, body: { id } };
    }),
  );

  /** Falla DESPUES de escribir: el cliente no tiene que recibir un 2xx. */
  rutas.post(
    '/escribir-y-fallar',
    tenantRoute(async ({ tx, tenant }) => {
      const id = randomUUID();

      await tx.auditLogEntry.create({
        data: {
          id,
          tenantId: tenant.id,
          entity: 'prueba',
          entityId: id,
          action: `${MARCA}-revertido`,
        },
        select: { id: true },
      });

      throw new Error('falla a proposito despues de escribir');
    }),
  );

  app.use(
    '/l/:slug/api/v1',
    tenantFromSlug((slug) =>
      Promise.resolve(slug === local.slug ? { id: local.id, status: 'active' } : null),
    ),
    rutas,
  );

  app.use(notFoundHandler());
  app.use(errorHandler());

  return app;
}

async function contarPorAccion(accion: string): Promise<number> {
  return withTenant(local.id, async (tx) =>
    tx.auditLogEntry.count({ where: { action: accion } }),
  );
}

describe('la respuesta sale despues del commit', () => {
  it('lo que escribio el handler ya esta visible cuando llega la respuesta', async () => {
    const res = await request(app).post(`/l/${local.slug}/api/v1/escribir-lento`).send();

    expect(res.status).toBe(201);

    // Sin ninguna espera: si la respuesta saliera antes del commit, esto seria
    // 0. Es exactamente lo que fallaba en CI.
    expect(await contarPorAccion(MARCA)).toBe(1);
  });

  it('si la transaccion falla, el cliente recibe un error y no queda nada escrito', async () => {
    const res = await request(app)
      .post(`/l/${local.slug}/api/v1/escribir-y-fallar`)
      .send();

    expect(res.status).toBe(500);
    expect(res.body.code).toBe('internal_error');

    // La fila se revirtio con la transaccion.
    expect(await contarPorAccion(`${MARCA}-revertido`)).toBe(0);
  });
});

describe('resolucion del local', () => {
  it('un slug que no existe da 404', async () => {
    const res = await request(app)
      .post(`/l/no-existe-${randomUUID().slice(0, 8)}/api/v1/escribir-lento`)
      .send();

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('not_found');
  });

  it('una ruta inexistente del local da 404', async () => {
    const res = await request(app).post(`/l/${local.slug}/api/v1/nada`).send();

    expect(res.status).toBe(404);
  });
});
