import type { Request } from 'express';

import type { AppError } from '../errors/index.js';
import { PROBLEM_CONTENT_TYPE, toProblem } from '../errors/index.js';

import { getRequestId } from './request-context.js';
import type { RouteResult } from './route-context.js';

/**
 * Un error devuelto como resultado, en vez de lanzado.
 *
 * **Para que existe.** Lanzar un error aborta la transaccion de la request, y
 * eso es lo correcto casi siempre. Pero hay un caso donde no: cuando lo que
 * falla TIENE que dejar rastro escrito. El ejemplo es el canje del codigo de
 * recuperacion, que suma un intento fallido: si el error se lanza, el
 * `attempts += 1` se va con el rollback y el limite de cinco intentos no se
 * aplica nunca, con lo que el millon de codigos posibles queda alcanzable
 * dentro de los diez minutos de vida del codigo.
 *
 * Devolviendo el error, la transaccion CONFIRMA el intento y el cliente recibe
 * igual su 4xx.
 *
 * El cuerpo lo arma `toProblem`, el mismo que usa el manejador central, asi que
 * la respuesta es indistinguible de la de un error lanzado: mismos miembros,
 * mismo `code`, mismo `requestId` y mismo content-type.
 *
 * **Cuando NO usarlo.** Si lo que falla no necesita escribir nada, se lanza el
 * error y listo: es mas corto y la transaccion se revierte sola. Esto es la
 * excepcion, no el camino normal.
 *
 * docs/Backend: "Manejo de errores" y "Recuperacion de contrasena".
 */
export function problemResult(req: Request, error: AppError): RouteResult {
  return {
    status: error.status,
    body: toProblem(error, getRequestId(req)),
    beforeSend: (res) => {
      res.setHeader('Content-Type', PROBLEM_CONTENT_TYPE);
    },
  };
}
