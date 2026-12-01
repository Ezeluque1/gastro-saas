import express from 'express';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { disconnectDatabase } from '../../src/shared/db/index.js';
import {
  errorHandler,
  notFoundHandler,
  requestContext,
  tenantFromSlug,
  tenantWriteGuard,
} from '../../src/shared/http/index.js';

/**
 * El guard que bloquea las escrituras con el local suspendido.
 *
 * Se prueba sobre una app propia con rutas de prueba, igual que
 * `route-context.test.ts`: el guard es de `shared/`, lo van a montar los modulos
 * de negocio desde la Fase 2, y lo que importa verificar es su comportamiento
 * frente a cada estado y cada metodo, no una ruta concreta.
 *
 * Que lo monta hoy en produccion: `POST /auth/activate`. Su caso esta en
 * `src/modules/auth/tests/auth-flow.test.ts`.
 *
 * docs/Backend: "Estados del tenant".
 */

afterAll(async () => {
  await disconnectDatabase();
});

/** Una app con el guard puesto, para un local con el estado indicado. */
function appConEstado(status: string): express.Express {
  const app = express();
  app.use(requestContext());
  app.use(express.json());

  const rutas = express.Router({ mergeParams: true });

  // El handler responde 200 siempre: si la respuesta llega, el guard dejo
  // pasar, y eso es justo lo que cada caso afirma o niega.
  const ok: express.RequestHandler = (_req, res) => {
    res.status(200).json({ paso: true });
  };

  rutas.get('/cosas', ok);
  rutas.post('/cosas', ok);
  rutas.patch('/cosas', ok);
  rutas.put('/cosas', ok);
  rutas.delete('/cosas', ok);

  app.use(
    '/l/:slug/api/v1',
    tenantFromSlug((slug) =>
      Promise.resolve(
        slug === 'un-local'
          ? { id: '00000000-0000-0000-0000-000000000001', status }
          : null,
      ),
    ),
    tenantWriteGuard(),
    rutas,
  );

  app.use(notFoundHandler());
  app.use(errorHandler());

  return app;
}

const BASE = '/l/un-local/api/v1/cosas';

describe('local suspendido', () => {
  const app = appConEstado('suspended');

  it('las lecturas pasan: el Dueno tiene que poder ver reportes y exportar', async () => {
    const res = await request(app).get(BASE);

    expect(res.status).toBe(200);
  });

  it('cada escritura da 403 tenant_suspended', async () => {
    for (const metodo of ['post', 'patch', 'put', 'delete'] as const) {
      const res = await request(app)[metodo](BASE).send({});

      expect(res.status, metodo).toBe(403);
      expect(res.body.code, metodo).toBe('tenant_suspended');
      expect(res.body.type, metodo).toBe('/errors/tenant_suspended');
      expect(res.body.requestId, metodo).toBeTypeOf('string');
    }
  });

  it('el detalle explica que se puede leer pero no registrar cambios', async () => {
    const res = await request(app).post(BASE).send({});

    expect(res.body.detail).toContain('suspendido');
  });
});

describe('los demas estados no bloquean nada', () => {
  // La suspension es el UNICO estado que frena escrituras. En mora todo
  // funciona con un aviso al Dueno, y un local cancelado no llega hasta aca
  // porque no deja entrar a nadie: eso lo frena el login.
  for (const status of ['pilot', 'active', 'past_due']) {
    it(`un local ${status} escribe con normalidad`, async () => {
      const app = appConEstado(status);

      const res = await request(app).post(BASE).send({});

      expect(res.status).toBe(200);
      expect(res.body.paso).toBe(true);
    });
  }
});

describe('sin local resuelto', () => {
  it('un slug que no existe da 404 y no 403', async () => {
    const app = appConEstado('suspended');

    const res = await request(app).post('/l/otro-local/api/v1/cosas').send({});

    // El guard no puede decidir sin el estado del local, asi que deja pasar y
    // el 404 lo da quien corresponde. Un 403 aca seria peor: diria que el
    // local existe y esta suspendido.
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('not_found');
  });
});
