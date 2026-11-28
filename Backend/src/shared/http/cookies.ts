import type { Response } from 'express';

/**
 * Lectura y escritura de cookies, a mano.
 *
 * No se usa `cookie-parser`: el sistema maneja una sola cookie de sesion (dos
 * con la de soporte, en la fase 8), y menos codigo de terceros en el camino de
 * autenticacion es mejor.
 *
 * docs/Backend: "Proteccion CSRF" (Cookie de sesion).
 */

/**
 * Lee una cookie de la cabecera `Cookie`.
 *
 * Devuelve `undefined` si no esta. No decodifica el valor: los tokens van en
 * base64url, que no necesita escapado.
 */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (header === undefined || header === '') return undefined;

  for (const part of header.split(';')) {
    const separador = part.indexOf('=');
    if (separador === -1) continue;

    if (part.slice(0, separador).trim() === name) {
      return part.slice(separador + 1).trim();
    }
  }

  return undefined;
}

export interface SessionCookieOptions {
  /** Path del local: `/l/{slug}`. */
  readonly path: string;
  readonly maxAgeSeconds: number;
}

/**
 * Fija la cookie de sesion.
 *
 * Los cuatro atributos tienen un motivo concreto:
 *
 *  - `httpOnly`: un XSS no puede leer el token con JavaScript.
 *  - `secure`: no viaja por HTTP en claro. Es lo que exige el prefijo
 *    `__Secure-`. En desarrollo funciona igual porque los navegadores tratan
 *    `http://localhost` como contexto seguro.
 *  - `sameSite: 'strict'`: el navegador no la manda cuando el pedido lo dispara
 *    otro sitio. Es la defensa en profundidad detras de la verificacion de
 *    origen.
 *  - `path` del local: quien trabaja en dos locales desde el mismo celular no
 *    mezcla sesiones, y el navegador NO manda la cookie de un local a las rutas
 *    de otro.
 *
 * Sin `domain` a proposito: asi queda atada al host exacto y ni el panel de
 * plataforma ni otros subdominios la reciben.
 */
export function setSessionCookie(
  res: Response,
  name: string,
  value: string,
  options: SessionCookieOptions,
): void {
  res.cookie(name, value, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: options.path,
    maxAge: options.maxAgeSeconds * 1000,
  });
}

/**
 * Borra la cookie de sesion.
 *
 * El path tiene que ser EL MISMO con el que se fijo, o el navegador la ignora y
 * la cookie queda viva en el cliente. Es un error clasico de logout.
 */
export function clearSessionCookie(res: Response, name: string, path: string): void {
  res.clearCookie(name, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path,
  });
}
