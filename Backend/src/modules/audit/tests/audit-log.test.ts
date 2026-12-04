import { randomUUID } from 'node:crypto';

import { afterAll, describe, expect, it } from 'vitest';

import { disconnectDatabase, withTenant } from '../../../shared/db/index.js';
import { platformModule } from '../../platform/index.js';
import { createTenantSchema } from '../../tenants/index.js';
import { auditModule } from '../index.js';

/**
 * La escritura en `audit_log`, contra la base real.
 *
 * Lo que importa verificar no es que el INSERT funcione, sino las dos
 * propiedades de las que depende que la auditoria sirva: que la entrada se
 * confirme o se revierta JUNTO con el cambio que registra, y que no termine
 * guardando un secreto.
 *
 * docs/Backend: "Modelo de datos" (Auditoria) y "Transacciones".
 */

afterAll(async () => {
  await disconnectDatabase();
});

async function nuevoLocal(): Promise<{ tenantId: string; ownerUserId: string }> {
  const input = createTenantSchema.parse({
    name: 'Rotiseria de prueba',
    slug: `audit-${randomUUID().slice(0, 8)}`,
    ownerName: 'Ana Perez',
    ownerEmail: `ana-${randomUUID().slice(0, 8)}@ejemplo.com`,
  });

  const result = await platformModule.service.createTenant(input);
  if (result.alreadyExisted) throw new Error('el local ya existia');

  return { tenantId: result.tenantId, ownerUserId: result.ownerUserId };
}

function contar(tenantId: string, entityId: string): Promise<number> {
  return withTenant(tenantId, async (tx) =>
    tx.auditLogEntry.count({ where: { entityId } }),
  );
}

describe('registrar una entrada', () => {
  it('queda escrita con quien, que y cuando', async () => {
    const local = await nuevoLocal();
    const entityId = randomUUID();

    await withTenant(local.tenantId, async (tx) =>
      auditModule.service.record(tx, local.tenantId, {
        userId: local.ownerUserId,
        entity: 'roles',
        entityId,
        action: 'permissions_replaced',
        before: { permissions: ['orders.view'] },
        after: { permissions: ['orders.view', 'orders.create'] },
      }),
    );

    const fila = await withTenant(local.tenantId, async (tx) =>
      tx.auditLogEntry.findFirstOrThrow({ where: { entityId } }),
    );

    expect(fila.userId).toBe(local.ownerUserId);
    expect(fila.entity).toBe('roles');
    expect(fila.action).toBe('permissions_replaced');
    expect(fila.before).toEqual({ permissions: ['orders.view'] });
    expect(fila.after).toEqual({ permissions: ['orders.view', 'orders.create'] });
    expect(fila.createdAt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('acepta un alta sin estado previo', async () => {
    const local = await nuevoLocal();
    const entityId = randomUUID();

    await withTenant(local.tenantId, async (tx) =>
      auditModule.service.record(tx, local.tenantId, {
        userId: local.ownerUserId,
        entity: 'roles',
        entityId,
        action: 'created',
        after: { name: 'Repositor' },
      }),
    );

    const fila = await withTenant(local.tenantId, async (tx) =>
      tx.auditLogEntry.findFirstOrThrow({ where: { entityId } }),
    );

    // NULL de SQL, no el valor JSON `null`: "no habia estado previo" no es lo
    // mismo que "el estado previo era null".
    expect(fila.before).toBeNull();
    expect(fila.after).toEqual({ name: 'Repositor' });
  });

  it('acepta una accion que no hizo ningun usuario', async () => {
    const local = await nuevoLocal();
    const entityId = randomUUID();

    // El bot de WhatsApp y las tareas programadas no son usuarios del local.
    await withTenant(local.tenantId, async (tx) =>
      auditModule.service.record(tx, local.tenantId, {
        userId: null,
        entity: 'orders',
        entityId,
        action: 'created',
      }),
    );

    const fila = await withTenant(local.tenantId, async (tx) =>
      tx.auditLogEntry.findFirstOrThrow({ where: { entityId } }),
    );

    expect(fila.userId).toBeNull();
  });
});

describe('la entrada vive y muere con el cambio que registra', () => {
  it('si la transaccion se revierte, no queda rastro', async () => {
    const local = await nuevoLocal();
    const entityId = randomUUID();

    // Esto es la razon de que la auditoria se escriba DENTRO de la transaccion
    // y no en afterCommit: un rastro de un cambio que nunca paso es peor que no
    // tener rastro, porque el Dueno leeria algo falso en una tabla que no se
    // puede corregir.
    await expect(
      withTenant(local.tenantId, async (tx) => {
        await auditModule.service.record(tx, local.tenantId, {
          userId: local.ownerUserId,
          entity: 'roles',
          entityId,
          action: 'created',
          after: { name: 'Repositor' },
        });

        throw new Error('el cambio fallo despues de auditar');
      }),
    ).rejects.toThrow('el cambio fallo despues de auditar');

    expect(await contar(local.tenantId, entityId)).toBe(0);
  });

  it('si la transaccion se confirma, el rastro queda', async () => {
    const local = await nuevoLocal();
    const entityId = randomUUID();

    // El par de la prueba de arriba: lo que decide no es el orden de las
    // operaciones sino el destino de la transaccion.
    await withTenant(local.tenantId, async (tx) => {
      await auditModule.service.record(tx, local.tenantId, {
        userId: local.ownerUserId,
        entity: 'roles',
        entityId,
        action: 'created',
        after: { name: 'Repositor' },
      });
    });

    expect(await contar(local.tenantId, entityId)).toBe(1);
  });
});

describe('secretos', () => {
  it('nunca llegan a la base, aunque el llamador los mande', async () => {
    const local = await nuevoLocal();
    const entityId = randomUUID();

    await withTenant(local.tenantId, async (tx) =>
      auditModule.service.record(tx, local.tenantId, {
        userId: local.ownerUserId,
        entity: 'users',
        entityId,
        action: 'password_reset',
        before: { login: 'caja1', passwordHash: '$argon2id$viejo' },
        after: { login: 'caja1', passwordHash: '$argon2id$nuevo' },
      }),
    );

    const fila = await withTenant(local.tenantId, async (tx) =>
      tx.auditLogEntry.findFirstOrThrow({ where: { entityId } }),
    );

    // La redaccion la hace el service, asi que el llamador no la puede saltear
    // olvidandose. Es lo que hace que esta garantia valga para los endpoints de
    // la fase 2.3, que todavia no existen.
    expect(fila.before).toEqual({ login: 'caja1', passwordHash: '[redactado]' });
    expect(fila.after).toEqual({ login: 'caja1', passwordHash: '[redactado]' });

    const crudo = JSON.stringify(fila);
    expect(crudo).not.toContain('argon2id');
  });
});

describe('aislamiento entre locales', () => {
  it('un local no ve la auditoria de otro', async () => {
    const unLocal = await nuevoLocal();
    const otroLocal = await nuevoLocal();
    const entityId = randomUUID();

    await withTenant(unLocal.tenantId, async (tx) =>
      auditModule.service.record(tx, unLocal.tenantId, {
        userId: unLocal.ownerUserId,
        entity: 'roles',
        entityId,
        action: 'created',
      }),
    );

    expect(await contar(unLocal.tenantId, entityId)).toBe(1);
    // Mismo entityId, otro contexto de tenant: RLS la esconde.
    expect(await contar(otroLocal.tenantId, entityId)).toBe(0);
  });
});
