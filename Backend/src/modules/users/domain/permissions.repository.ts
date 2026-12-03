import type { Tx } from '../../../shared/db/index.js';

import type { RoleAssignment } from './effective-permissions.js';

/**
 * Puerto para leer las asignaciones de rol de un usuario.
 *
 * Es lo que alimenta a `puede()`: la lectura corre DENTRO de la transaccion del
 * local, asi que RLS ya limita las filas al local de la sesion.
 *
 * Se separa de `MeRepository` (modulo `auth`) a proposito, aunque la consulta se
 * parezca: `/auth/me` arma una pantalla y trae nombres de sucursal y de rol para
 * mostrar, mientras esto corre en CADA request protegida y solo necesita lo que
 * decide el permiso.
 *
 * docs/Backend: "Autorizacion".
 */
export interface PermissionsRepository {
  loadAssignments(tx: Tx, userId: string): Promise<readonly RoleAssignment[]>;
}
