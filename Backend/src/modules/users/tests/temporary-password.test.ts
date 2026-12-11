import { describe, expect, it } from 'vitest';

import { checkPassword } from '../../../shared/crypto/index.js';
import {
  TEMPORARY_PASSWORD_TTL_HOURS,
  generateTemporaryPassword,
  temporaryPasswordExpiresAt,
} from '../domain/temporary-password.js';

/**
 * La clave temporal.
 *
 * Se prueba sin base porque es una regla pura, y se prueba con insistencia
 * porque un error aca no se nota: una clave con sesgo o con caracteres
 * ambiguos sigue funcionando, solo que es mas facil de adivinar o de tipear
 * mal.
 *
 * docs/Backend: "Recuperacion de contrasena y cierre de sesiones" (Clave
 * temporal).
 */

const MUESTRAS = 500;

describe('generateTemporaryPassword', () => {
  it('no trae caracteres ambiguos', () => {
    // El `0`/`O`, el `1`/`I`/`l`: lo que hace que alguien tipee mal una clave
    // que esta leyendo de una pantalla o de un papel.
    const prohibidos = /[0O1Il]/;

    for (let i = 0; i < MUESTRAS; i += 1) {
      const clave = generateTemporaryPassword();
      expect(clave, `muestra ${String(i)}`).not.toMatch(prohibidos);
    }
  });

  it('solo usa mayusculas, digitos y guiones', () => {
    for (let i = 0; i < MUESTRAS; i += 1) {
      expect(generateTemporaryPassword()).toMatch(/^[A-Z2-9-]+$/);
    }
  });

  it('tiene 12 caracteres al azar en grupos de 4', () => {
    const clave = generateTemporaryPassword();

    expect(clave).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(clave.replaceAll('-', '')).toHaveLength(12);
  });

  it('pasa la politica de claves del sistema', () => {
    // Si no la pasara, el usuario no podria entrar con ella: el login la
    // compara contra el hash, pero el cambio de clave y la activacion aplican
    // la politica, y una clave temporal que el propio sistema rechazaria seria
    // una trampa.
    for (let i = 0; i < MUESTRAS; i += 1) {
      expect(checkPassword(generateTemporaryPassword())).toBeNull();
    }
  });

  it('no repite', () => {
    const vistas = new Set<string>();

    for (let i = 0; i < MUESTRAS; i += 1) vistas.add(generateTemporaryPassword());

    // Con 32^12 posibles, una colision en 500 muestras significaria que el
    // sorteo esta roto (por ejemplo, una semilla fija).
    expect(vistas.size).toBe(MUESTRAS);
  });

  it('usa todo el alfabeto, sin huecos', () => {
    const usados = new Set<string>();

    for (let i = 0; i < MUESTRAS; i += 1) {
      for (const c of generateTemporaryPassword().replaceAll('-', '')) usados.add(c);
    }

    // 32 caracteres posibles y 6000 sorteos: si alguno no sale, el indice del
    // sorteo esta mal (un `length - 1` de mas, por ejemplo).
    expect(usados.size).toBe(32);
  });

  it('reparte parejo, sin sesgo por modulo', () => {
    const cuenta = new Map<string, number>();
    const total = 4000;

    for (let i = 0; i < total; i += 1) {
      for (const c of generateTemporaryPassword().replaceAll('-', '')) {
        cuenta.set(c, (cuenta.get(c) ?? 0) + 1);
      }
    }

    const esperado = (total * 12) / 32;
    const frecuencias = [...cuenta.values()];

    // Margen amplio a proposito: lo que se busca detectar es un sesgo
    // estructural (los primeros caracteres del alfabeto saliendo mucho mas
    // seguido), no una fluctuacion normal.
    expect(Math.min(...frecuencias)).toBeGreaterThan(esperado * 0.7);
    expect(Math.max(...frecuencias)).toBeLessThan(esperado * 1.3);
  });
});

describe('temporaryPasswordExpiresAt', () => {
  it('vence a las 72 horas', () => {
    const ahora = new Date('2026-01-01T10:00:00.000Z');

    const vence = temporaryPasswordExpiresAt(ahora);

    expect(TEMPORARY_PASSWORD_TTL_HOURS).toBe(72);
    expect(vence.toISOString()).toBe('2026-01-04T10:00:00.000Z');
  });

  it('siempre en el futuro', () => {
    expect(temporaryPasswordExpiresAt().getTime()).toBeGreaterThan(Date.now());
  });
});
