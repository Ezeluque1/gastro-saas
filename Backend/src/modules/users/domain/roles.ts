import { BusinessRuleError } from '../../../shared/errors/index.js';

/**
 * Reglas de los roles del local.
 *
 * Son funciones puras: cada una contesta una pregunta de "se puede o no", y el
 * caso de uso decide que hacer con la respuesta.
 *
 * docs/Backend: "Endpoints por modulo" (Usuarios y roles) y "Permisos por
 * defecto de cada rol".
 */

/** Lo que hace falta saber de un rol para decidir si se lo puede tocar. */
export interface RoleGuardInfo {
  readonly isSystem: boolean;
  readonly templateKey: string | null;
}

/** 422: el rol esta protegido para esta operacion. */
export function systemRoleLockedError(detail: string): BusinessRuleError {
  return new BusinessRuleError({
    code: 'system_role_locked',
    title: 'Rol protegido',
    detail,
  });
}

/** 422: el rol tiene usuarios asignados. */
export function roleInUseError(users: number): BusinessRuleError {
  return new BusinessRuleError({
    code: 'role_in_use',
    title: 'Rol en uso',
    detail: 'El rol tiene usuarios asignados. Reasignalos antes de borrarlo.',
    extra: { users },
  });
}

/**
 * Si se pueden editar los permisos del rol.
 *
 * Todos menos el Dueno. **No** es "todos menos los de sistema": el documento
 * dice que los roles iniciales traen un conjunto por defecto "que el Dueno puede
 * editar", asi que Encargado, Recepcionista y Delivery se editan aunque sean de
 * sistema. El unico bloqueado es el Dueno, y por una razon concreta: sus
 * permisos NO viven en `role_permissions`, se calculan en el codigo a partir de
 * `template_key`. Dejar editarlos aceptaria cambios que no tendrian ningun
 * efecto.
 */
export function canEditPermissions(role: RoleGuardInfo): boolean {
  return role.templateKey !== 'owner';
}

/**
 * Si se puede borrar el rol.
 *
 * Los cuatro de la plantilla no se borran: el codigo los busca por
 * `template_key` para calcular permisos y para decidir quien entra con el local
 * suspendido, asi que un local sin su rol `owner` queda sin Dueno posible.
 */
export function canDelete(role: RoleGuardInfo): boolean {
  return !role.isSystem;
}

/**
 * Si se puede renombrar el rol. **Siempre.**
 *
 * Existe como funcion con nombre porque la respuesta sorprende, y para que la
 * razon quede al lado de la pregunta en vez de perdida en un commit.
 *
 * Renombrar un rol de sistema **esta permitido**, y es justamente para lo que
 * existe `roles.template_key`: una clave estable para reconocerlo desde el
 * codigo "independiente del nombre, que el Dueno puede cambiar". Un local que
 * le dice "Cajero" al Recepcionista o "Jefe de turno" al Encargado tiene que
 * poder.
 *
 * Es una contradiccion que se resolvio al implementar la fase 2.2: el comentario
 * de `isSystem` en el esquema decia "no se puede borrar ni renombrar", y eso
 * dejaba sin sentido a `template_key`. La tabla de endpoints del documento, que
 * es el contrato, solo pide `system_role_locked` en el DELETE y en el PUT de
 * permisos del Dueno — nunca en el PATCH del nombre. Gana el documento, y el
 * comentario del esquema se corrigio.
 */
export function canRename(_role: RoleGuardInfo): boolean {
  return true;
}
