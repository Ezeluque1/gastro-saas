import { describe, expect, it } from 'vitest';

import { canResetPasswordOf, roleRank, wouldLeaveNoOwner } from '../domain/user-rules.js';
import type { Permission } from '../domain/permissions.js';

/**
 * Quien puede restablecerle la clave a quien, y el ultimo Dueno.
 *
 * Son las dos reglas de esta fase donde un error no se nota hasta que alguien
 * hace algo que no deberia poder: tomar la cuenta de su jefe, o dejar un local
 * sin nadie que lo administre.
 *
 * Se prueban sin base porque son funciones puras, y asi se puede recorrer la
 * tabla completa de combinaciones.
 *
 * docs/Backend: "Recuperacion de contrasena y cierre de sesiones" (Quien
 * restablece a quien).
 */

const SIN_PERMISOS: readonly Permission[] = [];
const ADMIN: readonly Permission[] = ['users.manage'];

function actor(templateKeys: string[]) {
  return { templateKeys, isOwner: templateKeys.includes('owner') };
}

function destino(templateKeys: string[], tenantWide = SIN_PERMISOS) {
  return { templateKeys, tenantWidePermissions: tenantWide };
}

describe('roleRank', () => {
  it('ordena los roles de la plantilla', () => {
    expect(roleRank(['owner'])).toBe(3);
    expect(roleRank(['manager'])).toBe(2);
    expect(roleRank(['cashier'])).toBe(1);
    // Recepcionista y Delivery comparten nivel: el documento los nombra juntos
    // y no dice que uno este sobre el otro.
    expect(roleRank(['courier'])).toBe(1);
  });

  it('un rol creado por el local no tiene nivel', () => {
    expect(roleRank([])).toBe(0);
  });

  it('con varios roles vale el mas alto', () => {
    // Un usuario puede tener rol distinto por sucursal: Encargado en una y
    // Recepcionista en otra. Lo que lo protege es el mas alto.
    expect(roleRank(['cashier', 'manager'])).toBe(2);
    expect(roleRank(['courier', 'owner', 'cashier'])).toBe(3);
  });

  it('ignora una clave desconocida', () => {
    // Si manana la plantilla sumara un rol y esta tabla no se actualizara, lo
    // seguro es tratarlo como sin nivel, no como el mas alto.
    expect(roleRank(['encargado_de_turno'])).toBe(0);
  });
});

describe('el Dueno', () => {
  it('restablece a cualquiera', () => {
    for (const key of ['manager', 'cashier', 'courier']) {
      expect(canResetPasswordOf(actor(['owner']), destino([key])), key).toBe(true);
    }
  });

  it('restablece a OTRO Dueno', () => {
    // Es la excepcion explicita del documento, y la unica forma de que un Dueno
    // que perdio el acceso lo recupere sin llamar a la plataforma.
    expect(canResetPasswordOf(actor(['owner']), destino(['owner']))).toBe(true);
  });

  it('restablece a un rol administrativo creado por el local', () => {
    expect(canResetPasswordOf(actor(['owner']), destino([], ADMIN))).toBe(true);
  });
});

describe('el Encargado', () => {
  it('restablece a Recepcionista y a Delivery', () => {
    expect(canResetPasswordOf(actor(['manager']), destino(['cashier']))).toBe(true);
    expect(canResetPasswordOf(actor(['manager']), destino(['courier']))).toBe(true);
  });

  it('NO restablece a un Dueno', () => {
    // Si pudiera, se convertiria en Dueno: quien genera la clave la ve.
    expect(canResetPasswordOf(actor(['manager']), destino(['owner']))).toBe(false);
  });

  it('NO restablece a otro Encargado', () => {
    // "Nadie restablece a un usuario de rol igual o superior." El unico caso
    // igual-contra-igual permitido es Dueno sobre Dueno.
    expect(canResetPasswordOf(actor(['manager']), destino(['manager']))).toBe(false);
  });

  it('NO restablece a un rol sin plantilla que tenga permisos de administracion', () => {
    // El agujero que el documento no cubre: un rol que creo el local no tiene
    // nivel, asi que por jerarquia quedaria en 0 y seria restablecible. Pero si
    // tiene `users.manage`, tomar esa cuenta da mas poder que el propio.
    expect(canResetPasswordOf(actor(['manager']), destino([], ADMIN))).toBe(false);

    for (const permiso of ['roles.manage', 'settings.manage'] as Permission[]) {
      expect(
        canResetPasswordOf(actor(['manager']), destino([], [permiso])),
        permiso,
      ).toBe(false);
    }
  });

  it('SI restablece a un rol sin plantilla sin permisos de administracion', () => {
    // El contraste: lo que bloquea no es "no tener plantilla", es tener poder
    // sobre las cuentas.
    expect(canResetPasswordOf(actor(['manager']), destino([]))).toBe(true);
  });

  it('SI restablece a alguien que solo puede exportar o cambiar precios', () => {
    // `data.export` y `prices.edit` son de alcance total pero dan poder sobre
    // los DATOS, no sobre las cuentas. Si contaran como administracion, el
    // Encargado no podria ayudar a un Recepcionista al que el Dueno le dio
    // permiso de exportar.
    expect(
      canResetPasswordOf(actor(['manager']), destino(['cashier'], ['data.export'])),
    ).toBe(true);
    expect(
      canResetPasswordOf(actor(['manager']), destino(['cashier'], ['prices.edit'])),
    ).toBe(true);
  });
});

describe('el Recepcionista con el permiso', () => {
  it('no restablece a un Delivery: mismo nivel', () => {
    // El permiso no viene por plantilla, pero el Dueno lo puede dar. Aun asi la
    // jerarquia manda.
    expect(canResetPasswordOf(actor(['cashier']), destino(['courier']))).toBe(false);
  });

  it('no restablece a otro Recepcionista', () => {
    expect(canResetPasswordOf(actor(['cashier']), destino(['cashier']))).toBe(false);
  });

  it('no restablece a un Encargado', () => {
    expect(canResetPasswordOf(actor(['cashier']), destino(['manager']))).toBe(false);
  });
});

describe('nadie se restablece a si mismo por esta via', () => {
  it('un Encargado no puede, porque su propio rol es igual al suyo', () => {
    // No es un agujero: para su propia clave existe POST /auth/change-password,
    // que pide la clave actual. Esta via la ve un tercero.
    expect(canResetPasswordOf(actor(['manager']), destino(['manager']))).toBe(false);
  });

  it('un Dueno si puede, por la excepcion Dueno sobre Dueno', () => {
    expect(canResetPasswordOf(actor(['owner']), destino(['owner']))).toBe(true);
  });
});

describe('wouldLeaveNoOwner', () => {
  it('bloquea cuando no queda ningun otro Dueno activo', () => {
    expect(wouldLeaveNoOwner(0)).toBe(true);
  });

  it('deja pasar cuando queda al menos uno', () => {
    expect(wouldLeaveNoOwner(1)).toBe(false);
    expect(wouldLeaveNoOwner(5)).toBe(false);
  });
});
