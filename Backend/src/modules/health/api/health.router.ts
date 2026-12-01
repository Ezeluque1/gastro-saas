import { Router } from 'express';

import type { HealthController } from './health.controller.js';

/**
 * Ruta del chequeo de salud.
 *
 * No usa `tenantRoute`: `/health` no pertenece a ningun local y no necesita
 * contexto de tenant ni transaccion. Por eso escribe la respuesta directo, que
 * es seguro porque no hay nada que confirmar.
 */
export function healthRouter(controller: HealthController): Router {
  const router = Router();

  router.get('/health', async (_req, res, next) => {
    try {
      const result = await controller.check();
      result.beforeSend?.(res);
      res.status(result.status).json(result.body);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
