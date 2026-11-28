import type { RequestHandler } from 'express';

import { config } from '../../config/index.js';
import { CsrfRejectedError } from '../errors/index.js';

/**
 * Proteccion CSRF por verificacion de origen.
 *
 * Como la sesion viaja en una cookie, el navegador la manda tambien cuando otro
 * sitio dispara un pedido hacia la API. No se usa un token CSRF aparte porque
 * el frontend y la API comparten origen.
 *
 * Sigue la guia de OWASP: `Sec-Fetch-Site` como senal principal y `SameSite`
 * como defensa en profundidad (eso ultimo lo pone la cookie).
 *
 * docs/Backend: "Proteccion CSRF".
 */

const METHODS_TO_CHECK = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Origen de una URL, o `null` si no se puede leer. */
function originOf(value: string | undefined): string | null {
  if (value === undefined || value === '') return null;

  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export function csrfGuard(): RequestHandler {
  const esperado = new URL(config.APP_ORIGIN).origin;

  return (req, _res, next) => {
    // GET nunca modifica datos, asi que no hace falta verificarlo. Es la regla
    // que permite apoyarse en SameSite como defensa adicional.
    if (!METHODS_TO_CHECK.has(req.method)) {
      next();
      return;
    }

    const fetchSite = req.headers['sec-fetch-site'];

    if (typeof fetchSite === 'string' && fetchSite.length > 0) {
      // Senal principal: la pone el navegador y el sitio que dispara el pedido
      // no la puede falsificar. `same-site` tambien se rechaza: un subdominio
      // comprometido no deberia poder escribir.
      if (fetchSite === 'same-origin') {
        next();
        return;
      }

      next(new CsrfRejectedError());
      return;
    }

    // Navegadores viejos: se cae a comparar el origen. La comparacion es exacta
    // sobre el origen COMPLETO, no un prefijo, para que
    // `app.dominio.otro.com` no pase.
    const origen = originOf(req.headers.origin) ?? originOf(req.headers.referer);

    // Sin ninguno de los dos, o con `Origin: null` (que llega como la cadena
    // "null" y no parsea), se rechaza. No se asume buena fe.
    if (origen === null || origen !== esperado) {
      next(new CsrfRejectedError());
      return;
    }

    next();
  };
}
