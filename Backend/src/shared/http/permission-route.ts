import type { Request, RequestHandler } from 'express';

import type { Tx } from '../db/index.js';
import {
  PasswordChangeRequiredError,
  PermissionDeniedError,
  TenantSuspendedError,
} from '../errors/index.js';

import type { RouteResult, SessionContext, SessionInfo } from './route-context.js';
import { sessionRoute } from './route-context.js';

/**
 * Verificacion de permisos de una ruta.
 *
 * **Por que esto NO es un middleware.** El documento lo llama "el middleware de
 * permisos" y lo ubica en el paso 4 del ciclo de una request, pero
 * `puede(usuario, permiso, sucursal)` LEE la base: las asignaciones de
 * `user_branch_roles` y los permisos de `role_permissions`. Esas lecturas tienen
 * que pasar dentro de la transaccion del local, porque es `withTenant()` el que
 * fija `app.tenant_id` y sin eso RLS no deja ver ninguna fila.
 *
 * Un middleware de Express corre ANTES de `withTenant()`, asi que no tiene
 * transaccion con la que leer. Es la misma tension que ya resolvio
 * `route-context.ts` con `tenantRoute` y `sessionRoute`, y la solucion es la
 * misma: un envoltorio mas de esa familia.
 *
 *     tenantRoute      abre la transaccion
 *     sessionRoute     + valida la sesion dentro de la transaccion
 *     permissionRoute  + carga los permisos y verifica, dentro de la misma
 *
 * El efecto es el que el documento busca: nadie llega al handler sin el
 * permiso, y con el mismo orden de ejecucion.
 *
 * **Por que es generico.** El catalogo de permisos y el calculo de permisos
 * efectivos son del modulo `users`, y `shared/` no depende de ningun modulo.
 * Asi que la politica (como se cargan y como se evaluan) se inyecta, igual que
 * `tenantFromSlug` recibe su resolutor.
 *
 * Son dos parametros de tipo, y los dos ganan algo concreto:
 *
 *  - `P`, los permisos efectivos: el handler los recibe con su tipo real y no
 *    como `unknown`.
 *  - `K`, el codigo de permiso: la politica del modulo lo ata al catalogo, asi
 *    que una ruta que pida `'roles.manages'` NO compila. Sin esto el codigo
 *    seria un `string` cualquiera y el error recien se veria en produccion,
 *    como un permiso que nadie tiene.
 *
 * docs/Backend: "Autorizacion" y "Ciclo de una request".
 */

/**
 * De donde sale la sucursal contra la que se evalua el permiso.
 *
 * No hay valor por defecto a proposito: cada ruta declara su alcance. Un
 * permiso de alcance total (precios, usuarios, roles, configuracion, exportar)
 * usa `tenantWide`; uno por sucursal la lee de la request.
 */
export type BranchResolver = (req: Request) => string | null;

/** Alcance total: el permiso no se evalua contra ninguna sucursal. */
export const tenantWide: BranchResolver = () => null;

/**
 * Lee la sucursal del query string.
 *
 * Si no viene, devuelve `null`, y un permiso por sucursal con sucursal nula no
 * se concede: falla cerrado. No se inventa "la primera sucursal del usuario",
 * que seria adivinar sobre que local escribe.
 */
export function branchFromQuery(name = 'branchId'): BranchResolver {
  return (req) => {
    const value = req.query[name];
    return typeof value === 'string' && value !== '' ? value : null;
  };
}

/** Lee la sucursal de un parametro de la ruta. */
export function branchFromParams(name = 'branchId'): BranchResolver {
  return (req) => {
    const value = req.params[name];
    return typeof value === 'string' && value !== '' ? value : null;
  };
}

/**
 * Como se cargan y se evaluan los permisos. La inyecta el modulo que los
 * conoce.
 *
 * `P` es el tipo de los permisos efectivos. `shared/` no sabe que forma tienen;
 * solo los pasa de `loadPermissions` a `can` y al handler.
 */
export interface PermissionPolicy<P, K extends string = string> {
  readonly cookieName: string;
  readonly validateSession: (tx: Tx, token: string) => Promise<SessionInfo | null>;
  /** Permisos efectivos del usuario, leidos dentro de la transaccion del local. */
  readonly loadPermissions: (tx: Tx, userId: string) => Promise<P>;
  readonly can: (permissions: P, permission: K, branchId: string | null) => boolean;
  /**
   * Si el usuario puede seguir usando el local estando SUSPENDIDO.
   *
   * Es la otra mitad de la suspension: `tenantWriteGuard()` frena las escrituras
   * de todos, y esto limita las lecturas. Son cosas distintas y por eso estan en
   * dos lugares: el guard decide por metodo HTTP y corre sin transaccion; esto
   * decide por rol, y los roles solo se pueden leer adentro.
   *
   * Es obligatorio, no opcional: una politica que lo pudiera omitir dejaria
   * entrar a todo el mundo a un local suspendido, y el olvido no se notaria
   * hasta que pasara.
   */
  readonly canUseSuspendedTenant: (permissions: P) => boolean;
}

/**
 * Lo que recibe un handler con permiso verificado: el contexto de sesion mas
 * los permisos efectivos y la sucursal contra la que se evaluo.
 *
 * Los permisos viajan al handler porque varias reglas los necesitan despues del
 * chequeo: el alcance por sucursal de una lista, o "nadie restablece a un
 * usuario de rol igual o superior" (fase 2.3).
 */
export interface PermissionContext<P> extends SessionContext {
  readonly permissions: P;
  /** La que resolvio el `BranchResolver` de la ruta. `null` en alcance total. */
  readonly branchId: string | null;
}

export type PermissionHandler<P> = (ctx: PermissionContext<P>) => Promise<RouteResult>;

/**
 * Frena a quien todavia no cambio su clave temporal.
 *
 * **Donde esta y donde NO.** Vive en los dos envoltorios de permisos, asi que
 * alcanza a todos los endpoints de negocio. Las rutas de `auth` usan
 * `sessionRoute` directo y quedan exentas POR CONSTRUCCION: entrar, salir, ver
 * la propia cuenta, cambiar la clave y administrar las propias sesiones tienen
 * que funcionar — si no, el usuario no podria ni cumplir con lo que se le pide.
 * Es el mismo criterio que la exencion de `auth` en el local suspendido.
 *
 * **Por que hace falta.** La clave temporal la genera y la VE quien da el alta.
 * La defensa que el documento describe es de comportamiento —si alguien la
 * usara antes que el empleado, tendria que fijar una clave propia y el empleado
 * no podria entrar— pero solo funciona si el intruso la CAMBIA. Sin este guard
 * podia usar la API indefinidamente sin dejar ese rastro.
 */
function requirePasswordChanged(session: SessionInfo): void {
  if (session.mustChangePassword) throw new PasswordChangeRequiredError();
}

/**
 * Envuelve un handler que solo exige **sesion**, sin un permiso del catalogo.
 *
 * Es lo que el documento llama "Sesion" en la columna de permisos: cualquier
 * usuario autenticado del local. Lo usan las lecturas que todo el mundo
 * necesita —el local, sus sucursales, sus ajustes—, porque sin ellas el
 * frontend no puede ni dibujar la pantalla.
 *
 * **Por que no alcanzaba `sessionRoute`.** Ese es mas abajo: no carga los
 * permisos ni aplica la regla del local suspendido. Las dos cosas hacen falta
 * igual — los permisos porque el handler los usa para recortar lo que devuelve
 * (un Encargado ve sus sucursales, no todas), y la suspension porque un
 * Recepcionista no tiene nada que hacer en un local suspendido ni para leer.
 *
 * La alternativa era exigir un permiso que todos los roles tengan, y eso seria
 * mentir: el dia que alguien edite un rol y le quite ese permiso, perderia
 * pantallas que no tienen nada que ver.
 */
export function authenticatedRoute<P>(
  policy: Omit<PermissionPolicy<P>, 'can'>,
  handler: PermissionHandler<P>,
): RequestHandler {
  return sessionRoute(policy.validateSession, policy.cookieName, async (ctx) => {
    requirePasswordChanged(ctx.session);

    const permissions = await policy.loadPermissions(ctx.tx, ctx.session.userId);

    if (ctx.tenant.status === 'suspended' && !policy.canUseSuspendedTenant(permissions)) {
      throw new TenantSuspendedError(
        'El local esta suspendido: solo el Dueno y el Encargado pueden entrar.',
      );
    }

    return handler({ ...ctx, permissions, branchId: null });
  });
}

/**
 * Envuelve un handler que exige un permiso.
 *
 * Se construye sobre `sessionRoute` para no repetir la validacion de la sesion
 * ni el manejo de la cookie.
 *
 * El `PermissionDeniedError` se lanza DENTRO de la transaccion, igual que el
 * `UnauthenticatedError` de `sessionRoute`: asi se revierte el `lastUsedAt` que
 * la validacion de la sesion acaba de escribir para una request que no se va a
 * atender.
 *
 * Un usuario desactivado no llega aca con una sesion viva: darlo de baja le
 * cierra las sesiones (`DELETE /users/{id}`, fase 2.3). Si quedara una, no
 * tendria asignaciones y el permiso no se concederia.
 */
export function permissionRoute<P, K extends string>(
  policy: PermissionPolicy<P, K>,
  permission: K,
  scope: BranchResolver,
  handler: PermissionHandler<P>,
): RequestHandler {
  return sessionRoute(policy.validateSession, policy.cookieName, async (ctx) => {
    // Antes del permiso: a quien tiene que cambiar la clave no le importa que
    // permiso le falta, le importa que tiene que cambiar la clave.
    requirePasswordChanged(ctx.session);

    const permissions = await policy.loadPermissions(ctx.tx, ctx.session.userId);
    const branchId = scope(ctx.req);

    if (!policy.can(permissions, permission, branchId)) {
      throw new PermissionDeniedError({ permission });
    }

    // El permiso se verifica PRIMERO, y la suspension despues. El orden importa:
    // asi la respuesta solo cambia donde la suspension cambio algo. A quien
    // nunca tuvo el permiso se le sigue contestando lo mismo que con el local
    // activo, en vez de hacerle creer que el problema es la suspension.
    if (ctx.tenant.status === 'suspended' && !policy.canUseSuspendedTenant(permissions)) {
      throw new TenantSuspendedError(
        'El local esta suspendido: solo el Dueno y el Encargado pueden entrar.',
      );
    }

    return handler({ ...ctx, permissions, branchId });
  });
}
