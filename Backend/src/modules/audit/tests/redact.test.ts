import { describe, expect, it } from 'vitest';

import { redactSensitive } from '../domain/audit.js';

/**
 * La redaccion de secretos antes de escribir en la auditoria.
 *
 * Importa mas que una validacion cualquiera: `audit_log` es de solo agregar, asi
 * que un hash que se escriba no se puede borrar despues, y la pantalla del
 * historial (fase 7) se la muestra al Dueno. O sea que el error no tiene
 * arreglo y ademas se expone.
 *
 * docs/Backend: "Modelo de datos" (Auditoria).
 */

describe('redactSensitive', () => {
  it('tapa el hash de clave y deja el resto', () => {
    const antes = redactSensitive({
      id: 'u-1',
      login: 'caja1',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$abc$def',
      mustChangePassword: true,
    });

    expect(antes).toEqual({
      id: 'u-1',
      login: 'caja1',
      // Queda la marca y no la clave borrada: que el campo cambio es parte de lo
      // que el Dueno tiene que poder ver.
      passwordHash: '[redactado]',
      mustChangePassword: true,
    });
  });

  it('tapa las dos convenciones de nombre, camelCase y snake_case', () => {
    // Un `before` puede venir de Prisma (camelCase) o de SQL directo
    // (snake_case). Las dos formas tienen que estar cubiertas.
    const resultado = redactSensitive({
      password_hash: 'x',
      activation_token_hash: 'y',
      code_hash: 'z',
      token_hash: 'w',
    }) as Record<string, unknown>;

    expect(Object.values(resultado)).toEqual([
      '[redactado]',
      '[redactado]',
      '[redactado]',
      '[redactado]',
    ]);
  });

  it('tapa adentro de objetos anidados y de arreglos', () => {
    const resultado = redactSensitive({
      usuarios: [
        { login: 'a', passwordHash: 'h1' },
        { login: 'b', passwordHash: 'h2' },
      ],
      sesion: { dispositivo: 'caja', tokenHash: 'h3' },
    });

    expect(resultado).toEqual({
      usuarios: [
        { login: 'a', passwordHash: '[redactado]' },
        { login: 'b', passwordHash: '[redactado]' },
      ],
      sesion: { dispositivo: 'caja', tokenHash: '[redactado]' },
    });
  });

  it('no destruye las fechas', () => {
    const fecha = new Date('2026-01-01T00:00:00.000Z');

    // Una fecha es un objeto sin claves propias: recorrerla la dejaria en `{}` y
    // el dato se perderia. Es el bug que esta prueba evita.
    const resultado = redactSensitive({ createdAt: fecha }) as { createdAt: Date };

    expect(resultado.createdAt).toBeInstanceOf(Date);
    expect(resultado.createdAt.toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('deja pasar lo que no es objeto', () => {
    expect(redactSensitive('un texto')).toBe('un texto');
    expect(redactSensitive(42)).toBe(42);
    expect(redactSensitive(null)).toBeNull();
    expect(redactSensitive(undefined)).toBeUndefined();
    expect(redactSensitive(true)).toBe(true);
  });

  it('no inventa claves que no estaban', () => {
    // Si la redaccion agregara las claves de la lista a todo objeto, la
    // auditoria mostraria campos que la entidad no tiene.
    expect(redactSensitive({ name: 'Encargado' })).toEqual({ name: 'Encargado' });
  });

  it('tapa tambien el valor en claro, no solo el hash', () => {
    // Un `after` armado a mano desde el cuerpo de la request puede traer la
    // clave en claro, que es peor que el hash.
    expect(redactSensitive({ password: 'una-clave', newPassword: 'otra' })).toEqual({
      password: '[redactado]',
      newPassword: '[redactado]',
    });
  });
});
