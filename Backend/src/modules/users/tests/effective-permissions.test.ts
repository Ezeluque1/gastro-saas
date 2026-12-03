import { describe, expect, it } from 'vitest';

import {
  ALL_PERMISSIONS,
  ROLE_TEMPLATES,
  TENANT_WIDE_PERMISSIONS,
  type Permission,
} from '../domain/permissions.js';
import {
  can,
  resolveEffectivePermissions,
  type RoleAssignment,
} from '../domain/effective-permissions.js';

/**
 * Permisos efectivos.
 *
 * Son dos reglas del documento que no se pueden verificar con el flujo HTTP,
 * porque hoy el unico usuario que existe es el Dueno: hace falta armar
 * asignaciones a mano. Y son justo las reglas donde un error no se nota hasta
 * que alguien hace algo que no deberia poder.
 *
 * docs/Backend: "Autorizacion" y "Permisos por defecto de cada rol" (Alcance).
 */

function plantilla(key: string): readonly Permission[] {
  const template = ROLE_TEMPLATES.find((r) => r.key === key);
  if (template === undefined) throw new Error(`sin plantilla ${key}`);
  return template.permissions;
}

const SUCURSAL_A = 'branch-a';
const SUCURSAL_B = 'branch-b';

/** El Dueno: alcance total y sin filas de permisos. */
const duenoGlobal: RoleAssignment = {
  branchId: null,
  roleId: 'rol-dueno',
  roleName: 'Dueño',
  templateKey: 'owner',
  permissions: [],
};

/** Un Encargado de una sola sucursal. */
const encargadoEnA: RoleAssignment = {
  branchId: SUCURSAL_A,
  roleId: 'rol-encargado',
  roleName: 'Encargado',
  templateKey: 'manager',
  permissions: plantilla('manager'),
};

describe('el Dueno', () => {
  it('tiene todos los permisos del catalogo, sin una sola fila guardada', () => {
    // Es la regla que hace que un permiso nuevo le llegue solo, sin migrar
    // datos y sin riesgo de que un local quede con un Dueno incompleto.
    const efectivos = resolveEffectivePermissions([duenoGlobal]);

    expect(efectivos.isOwner).toBe(true);
    expect([...efectivos.tenantWide].sort()).toEqual([...ALL_PERMISSIONS].sort());
    expect(efectivos.byBranch).toEqual({});
  });

  it('puede todo, en cualquier sucursal', () => {
    const efectivos = resolveEffectivePermissions([duenoGlobal]);

    for (const permission of ALL_PERMISSIONS) {
      expect(can(efectivos, permission, SUCURSAL_A), permission).toBe(true);
      expect(can(efectivos, permission, null), permission).toBe(true);
    }
  });
});

describe('alcance por sucursal', () => {
  it('un rol de una sola sucursal NO obtiene los permisos de todo el local', () => {
    // La regla del documento: el precio y la configuracion son unicos para el
    // local, asi que un Encargado de una sucursal no puede cambiar lo que ven
    // las demas, aunque su rol tuviera el permiso.
    const conTodo: RoleAssignment = {
      ...encargadoEnA,
      // El Dueno puede editar roles, asi que esto es un escenario posible.
      permissions: [...plantilla('manager'), ...TENANT_WIDE_PERMISSIONS],
    };

    const efectivos = resolveEffectivePermissions([conTodo]);

    expect(efectivos.tenantWide).toEqual([]);

    for (const permission of TENANT_WIDE_PERMISSIONS) {
      expect(efectivos.byBranch[SUCURSAL_A], permission).not.toContain(permission);
      expect(can(efectivos, permission, SUCURSAL_A), permission).toBe(false);
    }
  });

  it('el mismo rol con alcance total SI los obtiene', () => {
    // La contracara: con branchId nulo, los permisos de todo el local valen.
    const conTodoGlobal: RoleAssignment = {
      ...encargadoEnA,
      branchId: null,
      permissions: [...plantilla('manager'), 'prices.edit'],
    };

    const efectivos = resolveEffectivePermissions([conTodoGlobal]);

    expect(efectivos.tenantWide).toContain('prices.edit');
    expect(can(efectivos, 'prices.edit', null)).toBe(true);
    expect(can(efectivos, 'prices.edit', SUCURSAL_A)).toBe(true);
  });

  it('los permisos de una sucursal no valen en otra', () => {
    const efectivos = resolveEffectivePermissions([encargadoEnA]);

    expect(can(efectivos, 'stock.adjust', SUCURSAL_A)).toBe(true);
    expect(can(efectivos, 'stock.adjust', SUCURSAL_B)).toBe(false);
    // Sin sucursal, un permiso por sucursal no se cumple.
    expect(can(efectivos, 'stock.adjust', null)).toBe(false);
  });

  it('un usuario con rol en dos sucursales tiene cada conjunto por separado', () => {
    const cajeroEnB: RoleAssignment = {
      branchId: SUCURSAL_B,
      roleId: 'rol-cajero',
      roleName: 'Recepcionista / Cajero',
      templateKey: 'cashier',
      permissions: plantilla('cashier'),
    };

    const efectivos = resolveEffectivePermissions([encargadoEnA, cajeroEnB]);

    // El Encargado ajusta stock; el Cajero no.
    expect(can(efectivos, 'stock.adjust', SUCURSAL_A)).toBe(true);
    expect(can(efectivos, 'stock.adjust', SUCURSAL_B)).toBe(false);

    // Los dos pueden tomar pedidos, cada uno en la suya.
    expect(can(efectivos, 'orders.create', SUCURSAL_A)).toBe(true);
    expect(can(efectivos, 'orders.create', SUCURSAL_B)).toBe(true);
  });

  it('el repartidor solo ve y entrega', () => {
    const repartidor: RoleAssignment = {
      branchId: SUCURSAL_A,
      roleId: 'rol-delivery',
      roleName: 'Delivery',
      templateKey: 'courier',
      permissions: plantilla('courier'),
    };

    const efectivos = resolveEffectivePermissions([repartidor]);

    expect(can(efectivos, 'orders.view', SUCURSAL_A)).toBe(true);
    expect(can(efectivos, 'orders.deliver', SUCURSAL_A)).toBe(true);
    // Nada de caja ni de stock.
    expect(can(efectivos, 'cash.open', SUCURSAL_A)).toBe(false);
    expect(can(efectivos, 'stock.view', SUCURSAL_A)).toBe(false);
    expect(can(efectivos, 'orders.create', SUCURSAL_A)).toBe(false);
  });
});

describe('sin asignaciones', () => {
  it('un usuario sin rol no puede nada', () => {
    const efectivos = resolveEffectivePermissions([]);

    expect(efectivos.isOwner).toBe(false);
    expect(efectivos.tenantWide).toEqual([]);
    expect(efectivos.byBranch).toEqual({});

    for (const permission of ALL_PERMISSIONS) {
      expect(can(efectivos, permission, SUCURSAL_A), permission).toBe(false);
    }
  });
});

describe('can() frente a permisos efectivos inconsistentes', () => {
  it('niega un permiso de alcance total aunque venga listado por sucursal', () => {
    // `resolveEffectivePermissions` ya los saca de `byBranch`, asi que este
    // objeto no lo puede producir. Se arma a mano a proposito: la guarda de
    // `can()` es una SEGUNDA defensa, y sin esta prueba se podria borrar sin que
    // nada se pusiera en rojo (comprobado con una prueba de mutacion).
    //
    // Importa porque `can()` es publico: cualquier modulo puede llamarlo con
    // permisos que armo por su cuenta.
    for (const permission of TENANT_WIDE_PERMISSIONS) {
      const inconsistentes = {
        tenantWide: [],
        byBranch: { [SUCURSAL_A]: [permission] },
        isOwner: false,
        templateKeys: ['manager'],
      };

      expect(can(inconsistentes, permission, SUCURSAL_A), permission).toBe(false);
    }
  });

  it('un permiso por sucursal si se concede desde byBranch', () => {
    // El contraste del caso de arriba: lo que niega no es "venir de byBranch",
    // es ser de alcance total.
    const efectivos = {
      tenantWide: [],
      byBranch: { [SUCURSAL_A]: ['orders.view' as Permission] },
      isOwner: false,
      templateKeys: ['cashier'],
    };

    expect(can(efectivos, 'orders.view', SUCURSAL_A)).toBe(true);
    expect(can(efectivos, 'orders.view', SUCURSAL_B)).toBe(false);
  });
});
