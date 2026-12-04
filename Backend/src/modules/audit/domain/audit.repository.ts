import type { Tx } from '../../../shared/db/index.js';

import type { AuditEntry } from './audit.js';

/**
 * Puerto para escribir en la auditoria.
 *
 * La escritura va DENTRO de la transaccion de quien hizo el cambio, no despues.
 * Es una diferencia con `afterCommit`, que existe para los efectos externos (un
 * email): aca lo que se quiere es lo contrario — que el cambio y su rastro se
 * confirmen o se reviertan JUNTOS. Un cambio de permisos sin entrada de
 * auditoria es exactamente lo que la auditoria tiene que impedir.
 *
 * docs/Backend: "Transacciones" ("en la misma transaccion van el recalculo ...
 * y la auditoria").
 */
export interface AuditRepository {
  /** Devuelve el id de la entrada escrita. */
  append(tx: Tx, tenantId: string, entry: AuditEntry): Promise<string>;
}
