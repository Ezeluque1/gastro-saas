import type { Router } from 'express';

import { HealthController } from './api/health.controller.js';
import { healthRouter } from './api/health.router.js';

/**
 * Configuracion del modulo `health`.
 *
 * Sin service ni repository: el chequeo no tiene regla de negocio ni datos
 * propios. Las carpetas se crean cuando hagan falta.
 */
export interface HealthModule {
  readonly routes: Router;
}

export function createHealthModule(): HealthModule {
  return { routes: healthRouter(new HealthController()) };
}

export const healthModule = createHealthModule();
