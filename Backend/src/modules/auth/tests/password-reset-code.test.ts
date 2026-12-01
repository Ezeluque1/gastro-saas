import { describe, expect, it } from 'vitest';

import {
  MAX_RESET_ATTEMPTS,
  RESET_CODE_LENGTH,
  RESET_CODE_TTL_SECONDS,
  generateResetCode,
  isResetCodeUsable,
  resetCodeExpiresAt,
} from '../domain/password-reset.js';

/**
 * El codigo de recuperacion: forma, vencimiento y cuando deja de servir.
 *
 * Son funciones puras, asi que se prueban sin base ni HTTP.
 *
 * docs/Backend: "Recuperacion de contrasena y cierre de sesiones".
 */

describe('generacion del codigo', () => {
  it('son seis digitos, siempre', () => {
    for (let i = 0; i < 500; i++) {
      expect(generateResetCode()).toMatch(/^\d{6}$/);
    }
  });

  it('los codigos con ceros adelante se emiten igual', () => {
    // Con padding, `000042` es un codigo tan posible como cualquier otro. Sin
    // el, el espacio real se reduciria y los codigos bajos no saldrian nunca.
    // Se generan muchos y se verifica que el largo nunca se acorte, que es la
    // forma de detectar que falta el padding sin depender del azar.
    const largos = new Set<number>();

    for (let i = 0; i < 20_000; i++) {
      largos.add(generateResetCode().length);
    }

    expect([...largos]).toEqual([RESET_CODE_LENGTH]);
  });

  it('no repite el mismo codigo una y otra vez', () => {
    const codigos = new Set<string>();

    for (let i = 0; i < 200; i++) codigos.add(generateResetCode());

    // Con un millon de valores posibles, 200 tiradas chocan muy poco. Un
    // generador roto (constante, o con un rango de dos o tres valores) cae
    // aca de inmediato.
    expect(codigos.size).toBeGreaterThan(190);
  });

  it('cubre todo el rango, de los mas bajos a los mas altos', () => {
    let vioBajos = false;
    let vioAltos = false;

    for (let i = 0; i < 20_000; i++) {
      const valor = Number(generateResetCode());
      if (valor < 100_000) vioBajos = true;
      if (valor >= 900_000) vioAltos = true;
    }

    // Un `% 1000000` sobre bytes crudos o un rango mal armado dejaria una de
    // las dos mitades sin tocar.
    expect(vioBajos, 'codigos por debajo de 100000').toBe(true);
    expect(vioAltos, 'codigos por encima de 900000').toBe(true);
  });
});

describe('vencimiento', () => {
  it('vence diez minutos despues de emitirse', () => {
    const ahora = new Date('2026-03-01T12:00:00.000Z');

    expect(resetCodeExpiresAt(ahora).toISOString()).toBe('2026-03-01T12:10:00.000Z');
    expect(RESET_CODE_TTL_SECONDS).toBe(600);
  });
});

describe('cuando un codigo sirve', () => {
  const ahora = new Date('2026-03-01T12:00:00.000Z');
  const vivo = {
    expiresAt: new Date('2026-03-01T12:05:00.000Z'),
    usedAt: null,
    attempts: 0,
  };

  it('sirve si no se uso, no vencio y le quedan intentos', () => {
    expect(isResetCodeUsable(vivo, ahora)).toBe(true);
  });

  it('no sirve si ya se uso', () => {
    expect(isResetCodeUsable({ ...vivo, usedAt: ahora }, ahora)).toBe(false);
  });

  it('no sirve si vencio', () => {
    const vencido = { ...vivo, expiresAt: new Date('2026-03-01T11:59:59.000Z') };

    expect(isResetCodeUsable(vencido, ahora)).toBe(false);
  });

  it('no sirve justo en el instante del vencimiento', () => {
    // El limite es estricto: vencer "a los diez minutos" significa que a los
    // diez minutos ya no sirve.
    expect(isResetCodeUsable({ ...vivo, expiresAt: ahora }, ahora)).toBe(false);
  });

  it('no sirve con los cinco intentos agotados', () => {
    expect(isResetCodeUsable({ ...vivo, attempts: MAX_RESET_ATTEMPTS }, ahora)).toBe(
      false,
    );
    // Con uno menos todavia queda una oportunidad.
    expect(isResetCodeUsable({ ...vivo, attempts: MAX_RESET_ATTEMPTS - 1 }, ahora)).toBe(
      true,
    );
  });
});
