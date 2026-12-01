import { describe, expect, it } from 'vitest';

import {
  MIN_PASSWORD_LENGTH,
  checkPassword,
  hashPassword,
  needsRehash,
  verifyAgainstDecoy,
  verifyPassword,
} from '../../src/shared/crypto/password.js';
import {
  generateToken,
  hashToken,
  tokenHashEquals,
} from '../../src/shared/crypto/tokens.js';

/**
 * Hashing de contrasenas y tokens.
 *
 * Son las piezas sobre las que se apoya todo el login, asi que conviene
 * probarlas aparte del flujo: un error aca no se veria como un fallo de
 * autenticacion, sino como un login que "a veces no anda".
 *
 * docs/Backend: "Autenticacion" y "Recuperacion de contrasena".
 */

describe('contrasenas', () => {
  it('el hash es argon2id y no guarda la clave', async () => {
    const hash = await hashPassword('una-clave-decente');

    // El prefijo dice el algoritmo: si manana alguien lo cambia a argon2i o
    // argon2d por error, esto lo marca.
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(hash).not.toContain('una-clave-decente');
  });

  it('dos hashes de la misma clave son distintos', async () => {
    // Sal aleatoria: sin esto, dos empleados con la misma clave tendrian el
    // mismo hash y se notaria en un volcado de la tabla.
    const a = await hashPassword('una-clave-decente');
    const b = await hashPassword('una-clave-decente');

    expect(a).not.toBe(b);
  });

  it('verifica la correcta y rechaza la incorrecta', async () => {
    const hash = await hashPassword('una-clave-decente');

    expect(await verifyPassword(hash, 'una-clave-decente')).toBe(true);
    expect(await verifyPassword(hash, 'una-clave-decent')).toBe(false);
    expect(await verifyPassword(hash, '')).toBe(false);
  });

  it('un hash corrupto devuelve false en vez de lanzar', async () => {
    // Importa: si lanzara, el login terminaria en un 500, y un 500 solo para
    // ciertos usuarios delata que esas cuentas existen.
    expect(await verifyPassword('no-es-un-hash', 'x')).toBe(false);
    expect(await verifyPassword('', 'x')).toBe(false);
    expect(await verifyPassword('$argon2id$roto', 'x')).toBe(false);
  });

  it('un hash recien creado no necesita rehash', async () => {
    expect(needsRehash(await hashPassword('una-clave-decente'))).toBe(false);
  });

  it('un hash con parametros mas debiles si necesita rehash', () => {
    // Hash real de argon2id con m=4096, muy por debajo de los 19 MiB actuales.
    // Es el caso que importa: subir el costo no tiene que dejar claves viejas
    // guardadas con parametros de hace anos.
    const viejo =
      '$argon2id$v=19$m=4096,t=3,p=1$c29tZXNhbHRzb21lc2FsdA$iWh06vD8Fy27wkQciRsVCRJWy8RNIAeJkQqTEjVfLQI';

    expect(needsRehash(viejo)).toBe(true);
  });

  it('el senuelo siempre da false y gasta tiempo parecido', async () => {
    const hash = await hashPassword('una-clave-decente');

    // Se "calienta" el senuelo antes de medir. La primera llamada calcula el
    // hash senuelo (perezoso), asi que cuesta hash + verify, mas o menos el
    // doble que un verify suelto. Eso falseaba la medicion: el ratio daba 2
    // por esa unica llamada, no porque el senuelo sea mas lento.
    //
    // Lo que importa en produccion es el estado estable: despues del primer
    // login el senuelo ya esta calculado, y es ahi donde el tiempo no tiene que
    // distinguir un usuario inexistente de una clave incorrecta.
    await verifyAgainstDecoy('calentando');

    const t0 = performance.now();
    await verifyPassword(hash, 'incorrecta');
    const conHashReal = performance.now() - t0;

    const t1 = performance.now();
    const resultado = await verifyAgainstDecoy('incorrecta');
    const conSenuelo = performance.now() - t1;

    expect(resultado).toBe(false);

    // No se mide una igualdad exacta: en una maquina compartida el ruido es
    // grande, y una asercion de tiempo demasiado ajustada se vuelve una prueba
    // que falla sola en CI. Lo que se verifica es el orden de magnitud, que es
    // lo que haria distinguible un usuario inexistente de una clave incorrecta.
    const mayor = Math.max(conHashReal, conSenuelo);
    const menor = Math.min(conHashReal, conSenuelo);
    expect(mayor / Math.max(menor, 1)).toBeLessThan(10);
  });
});

describe('politica de contrasena', () => {
  it('acepta una clave razonable', () => {
    expect(checkPassword('una-clave-decente')).toBeNull();
    expect(checkPassword('Rotiseria2026!')).toBeNull();
  });

  it('rechaza las mas cortas que el minimo', () => {
    expect(checkPassword('a'.repeat(MIN_PASSWORD_LENGTH - 1))).toBe('too_short');
    expect(checkPassword('a'.repeat(MIN_PASSWORD_LENGTH))).not.toBe('too_short');
  });

  it('rechaza las mas comunes, sin importar mayusculas', () => {
    expect(checkPassword('password')).toBe('too_common');
    expect(checkPassword('PASSWORD')).toBe('too_common');
    expect(checkPassword('12345678')).toBe('too_common');
    expect(checkPassword('rotiseria')).toBe('too_common');
  });

  it('rechaza solo espacios', () => {
    expect(checkPassword('        ')).toBe('only_whitespace');
  });
});

describe('tokens', () => {
  it('cada token es distinto y entra en una URL sin escapar', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => generateToken()));

    expect(tokens.size).toBe(50);

    for (const token of tokens) {
      // base64url: nada de +, / ni =.
      expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(encodeURIComponent(token)).toBe(token);
    }
  });

  it('el token tiene al menos 256 bits de entropia', () => {
    // 32 bytes en base64url son 43 caracteres. Es lo que justifica usar
    // SHA-256 en vez de argon2: no hay nada que adivinar.
    expect(generateToken().length).toBeGreaterThanOrEqual(43);
  });

  it('el hash es estable, hexadecimal y no contiene el token', () => {
    const token = generateToken();
    const hash = hashToken(token);

    expect(hash).toBe(hashToken(token));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token);
  });

  it('tokens distintos dan hashes distintos', () => {
    expect(hashToken(generateToken())).not.toBe(hashToken(generateToken()));
  });

  it('la comparacion de hashes reconoce iguales y distintos', () => {
    const hash = hashToken(generateToken());

    expect(tokenHashEquals(hash, hash)).toBe(true);
    expect(tokenHashEquals(hash, hashToken(generateToken()))).toBe(false);
    // Largos distintos: no puede lanzar, tiene que devolver false.
    expect(tokenHashEquals(hash, 'corto')).toBe(false);
    expect(tokenHashEquals(hash, '')).toBe(false);
  });
});
