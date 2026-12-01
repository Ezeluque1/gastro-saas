import { checkDatabase } from '../../../shared/db/index.js';
import { ServiceUnavailableError } from '../../../shared/errors/index.js';
import type { RouteResult } from '../../../shared/http/index.js';

/**
 * Controller del chequeo de salud.
 *
 * No tiene service ni repository, y no es una excepcion por descuido: no hay
 * regla de negocio que separar ni datos propios que consultar. Lo unico que
 * hace es preguntarle a la base si responde, y eso ya vive en
 * `shared/db/checkDatabase`.
 *
 * Inventar un HealthService que solo reenvie la llamada agregaria una capa sin
 * contenido.
 *
 * docs/Backend: "Monitoreo" (Uptime) y "Backups y observabilidad".
 */
export class HealthController {
  /**
   * `GET /health`
   *
   * Queda FUERA del versionado y fuera del path del local: es la ruta que mira
   * el monitor de uptime, que no tiene sesion ni conoce ningun slug.
   *
   * Hace una consulta simple a la base y responde 200 solo si la conexion
   * funciona. Si la base no responde da 503 `service_unavailable`, que es lo
   * que dispara la alerta.
   */
  async check(): Promise<RouteResult> {
    try {
      await checkDatabase();
    } catch (error) {
      throw error instanceof ServiceUnavailableError
        ? error
        : new ServiceUnavailableError('No se pudo conectar con la base de datos.');
    }

    return {
      status: 200,
      body: { status: 'ok' },
      // Sin cache: un monitor tiene que ver el estado de ahora, no el de antes.
      beforeSend: (res) => {
        res.setHeader('Cache-Control', 'no-store');
      },
    };
  }
}
