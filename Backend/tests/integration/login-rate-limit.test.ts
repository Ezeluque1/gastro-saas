import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import {
  errorHandler,
  loginRateLimitPerAccount,
  loginRateLimitPerIp,
  requestContext,
} from '../../src/shared/http/index.js';

/**
 * Limite de intentos de login.
 *
 * Se prueba con una app minima y no con la real: en el entorno de pruebas el
 * limite se saltea a proposito, para que los contadores no se compartan entre
 * casos y una prueba no haga fallar a la siguiente. Aca se construye con el
 * limite habilitado y bajo, que es la unica forma de verificar que funciona.
 *
 * docs/Backend: "Proteccion del login" y la tabla de codigos de error.
 */

function appConLimite(opciones: { porCuenta?: number; porIp?: number }): express.Express {
  const app = express();
  app.use(requestContext());
  app.use(express.json());

  // mergeParams igual que en el montaje real, para que :slug llegue.
  const router = express.Router({ mergeParams: true });

  if (opciones.porIp !== undefined) {
    router.use(loginRateLimitPerIp({ limit: opciones.porIp, enabledInTests: true }));
  }
  if (opciones.porCuenta !== undefined) {
    router.use(
      loginRateLimitPerAccount({ limit: opciones.porCuenta, enabledInTests: true }),
    );
  }

  router.post('/auth/login', (_req, res) => {
    res.status(401).json({ code: 'invalid_credentials' });
  });

  app.use('/l/:slug/api/v1', router);
  app.use(errorHandler());

  return app;
}

describe('limite por cuenta', () => {
  it('al pasarse responde 429 con Retry-After', async () => {
    const app = appConLimite({ porCuenta: 2 });
    const url = '/l/un-local/api/v1/auth/login';

    for (let i = 0; i < 2; i += 1) {
      const res = await request(app).post(url).send({ login: 'dueno', password: 'x' });
      expect(res.status, `intento ${String(i + 1)}`).toBe(401);
    }

    const bloqueado = await request(app)
      .post(url)
      .send({ login: 'dueno', password: 'x' });

    expect(bloqueado.status).toBe(429);
    expect(bloqueado.body.code).toBe('rate_limited');
    // El frontend necesita saber cuanto esperar.
    expect(bloqueado.headers['retry-after']).toBeDefined();
    expect(Number(bloqueado.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('cuenta por (local, usuario), asi que otro usuario no queda bloqueado', async () => {
    const app = appConLimite({ porCuenta: 2 });
    const url = '/l/un-local/api/v1/auth/login';

    for (let i = 0; i < 3; i += 1) {
      await request(app).post(url).send({ login: 'dueno', password: 'x' });
    }

    // El Dueno ya esta bloqueado...
    expect(
      (await request(app).post(url).send({ login: 'dueno', password: 'x' })).status,
    ).toBe(429);

    // ...pero el cajero del mismo local puede entrar. Si compartieran
    // contador, un atacante dejaria sin login a todo el local probando una sola
    // cuenta.
    expect(
      (await request(app).post(url).send({ login: 'cajero', password: 'x' })).status,
    ).toBe(401);
  });

  it('no mezcla el mismo usuario de locales distintos', async () => {
    const app = appConLimite({ porCuenta: 2 });

    for (let i = 0; i < 3; i += 1) {
      await request(app)
        .post('/l/local-a/api/v1/auth/login')
        .send({ login: 'dueno', password: 'x' });
    }

    expect(
      (
        await request(app)
          .post('/l/local-b/api/v1/auth/login')
          .send({ login: 'dueno', password: 'x' })
      ).status,
    ).toBe(401);
  });

  it('normaliza las mayusculas, asi no se duplica el cupo', async () => {
    const app = appConLimite({ porCuenta: 2 });
    const url = '/l/un-local/api/v1/auth/login';

    await request(app).post(url).send({ login: 'dueno', password: 'x' });
    await request(app).post(url).send({ login: 'DUENO', password: 'x' });

    // Si no se normalizara, este seria el primer intento de "Dueno".
    const tercero = await request(app).post(url).send({ login: 'Dueno', password: 'x' });

    expect(tercero.status).toBe(429);
  });
});

describe('limite por IP', () => {
  it('frena probar una clave contra muchas cuentas', async () => {
    // El limite por cuenta no lo detecta, porque cada intento va a un usuario
    // distinto. Para eso esta el limite por IP.
    const app = appConLimite({ porIp: 3 });
    const url = '/l/un-local/api/v1/auth/login';

    for (let i = 0; i < 3; i += 1) {
      const res = await request(app)
        .post(url)
        .send({ login: `usuario-${String(i)}`, password: 'password' });
      expect(res.status).toBe(401);
    }

    const bloqueado = await request(app)
      .post(url)
      .send({ login: 'usuario-nuevo', password: 'password' });

    expect(bloqueado.status).toBe(429);
    expect(bloqueado.body.code).toBe('rate_limited');
  });
});
