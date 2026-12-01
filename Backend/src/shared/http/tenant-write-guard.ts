import type { RequestHandler } from 'express';

import { TenantSuspendedError } from '../errors/index.js';

/**
 * Bloquea las escrituras cuando el local esta suspendido.
 *
 * El documento es claro en el porque: "un local en pleno turno no puede quedar
 * trabado". Suspender no corta el acceso, lo congela — el Dueno y el Encargado
 * siguen entrando para leer reportes, ver el historial y exportar sus datos, y
 * lo que no se puede es registrar cambios nuevos.
 *
 * Va DESPUES de `tenantFromSlug`, que es quien resuelve el estado del local.
 * Sin eso no hay nada que mirar, y el guard deja pasar: un local que no se
 * resolvio termina en 404 por otro camino.
 *
 * **Que NO bloquea, a proposito.**
 *
 *  - Las lecturas. `GET`, `HEAD` y `OPTIONS` pasan siempre.
 *  - Las rutas de `auth`, salvo la activacion. Entrar, salir, cambiar la clave
 *    y cerrar sesiones tienen que seguir funcionando con el local suspendido:
 *    son escrituras tecnicas y no de negocio, y bloquearlas dejaria al Dueno
 *    sin poder llegar a los reportes que la suspension si le permite ver. La
 *    activacion si se bloquea, porque incorporar usuarios nuevos a un local
 *    suspendido es justo lo que la suspension evita.
 *  - El cierre de la caja abierta y las rendiciones de los repartidores, que el
 *    documento exceptua explicitamente. Eso llega con la Fase 6, y la excepcion
 *    se hace no montando el guard en esas rutas.
 *
 * **Que falta todavia.** El documento tambien pide que con el local suspendido
 * solo entren el Dueno y el Encargado, y que los demas roles vean "contacta al
 * administrador". Eso es una decision de autorizacion por ROL, necesita los
 * roles en el contexto de la sesion y va con `puede()` en la Fase 2. Hoy no hay
 * ninguna ruta de lectura de negocio, asi que no cambia nada en la practica.
 *
 * `cancelled` no se trata aca: un local cancelado no deja entrar a nadie, y eso
 * lo frena el login (`tenantAllowsLogin`).
 *
 * docs/Backend: "Estados del tenant" y la tabla de codigos de error.
 */

/** Metodos que no modifican datos. */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function tenantWriteGuard(): RequestHandler {
  return (req, _res, next) => {
    if (READ_METHODS.has(req.method)) {
      next();
      return;
    }

    if (req.tenant?.status === 'suspended') {
      next(new TenantSuspendedError());
      return;
    }

    next();
  };
}
