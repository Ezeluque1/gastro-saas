import { describe, expect, it } from 'vitest';

import { MAX_RANGES_PER_DAY, checkSchedule, parseTime } from '../domain/schedule.js';

/**
 * Los horarios de atencion.
 *
 * Se prueban sin base porque son una regla pura, y con insistencia porque un
 * horario mal guardado no falla: queda ahi, y el local figura abierto cuando
 * esta cerrado.
 *
 * docs/Backend: "Modelo de datos" (branches).
 */

describe('parseTime', () => {
  it('convierte HH:MM a minutos', () => {
    expect(parseTime('00:00')).toBe(0);
    expect(parseTime('11:30')).toBe(690);
    expect(parseTime('23:59')).toBe(1439);
  });

  it('rechaza lo que no es HH:MM de 24 horas', () => {
    for (const malo of ['24:00', '23:60', '9:00', '09:0', '0900', '', '9', 'ab:cd']) {
      expect(parseTime(malo), malo).toBeNull();
    }
  });
});

describe('un horario valido', () => {
  it('acepta el vacio: el local sin horarios cargados', () => {
    expect(checkSchedule({})).toBeNull();
  });

  it('acepta un dia con arreglo vacio: cerrado', () => {
    expect(checkSchedule({ mon: [] })).toBeNull();
  });

  it('acepta el turno partido, que es el caso normal de una rotiseria', () => {
    // Mediodia y noche, con la tarde cerrada. Si esto no se pudiera expresar,
    // la forma no serviria para el negocio.
    expect(
      checkSchedule({
        mon: [
          { from: '11:00', to: '15:00' },
          { from: '19:30', to: '23:59' },
        ],
      }),
    ).toBeNull();
  });

  it('acepta un tramo que cruza la medianoche', () => {
    // Viernes a la noche hasta la madrugada del sabado: el horario mas
    // rentable del negocio.
    expect(checkSchedule({ fri: [{ from: '19:30', to: '00:30' }] })).toBeNull();
  });

  it('acepta dos tramos pegados', () => {
    // El fin es exclusivo, asi que 15:00 cierra uno y abre el otro sin
    // solaparse. Es como se carga un horario corrido partido por comodidad.
    expect(
      checkSchedule({
        sat: [
          { from: '11:00', to: '15:00' },
          { from: '15:00', to: '19:00' },
        ],
      }),
    ).toBeNull();
  });

  it('acepta el maximo de tramos por dia', () => {
    const cuatro = [
      { from: '08:00', to: '10:00' },
      { from: '11:00', to: '13:00' },
      { from: '14:00', to: '16:00' },
      { from: '17:00', to: '19:00' },
    ];

    expect(cuatro).toHaveLength(MAX_RANGES_PER_DAY);
    expect(checkSchedule({ sun: cuatro })).toBeNull();
  });

  it('acepta la semana completa', () => {
    const turno = [
      { from: '11:00', to: '15:00' },
      { from: '19:00', to: '00:30' },
    ];

    expect(
      checkSchedule({
        mon: turno,
        tue: turno,
        wed: turno,
        thu: turno,
        fri: turno,
        sat: turno,
        sun: turno,
      }),
    ).toBeNull();
  });
});

describe('un horario que no sirve', () => {
  it('rechaza una hora mal escrita y dice cual', () => {
    const problema = checkSchedule({ mon: [{ from: '25:00', to: '23:00' }] });

    expect(problema?.kind).toBe('bad_time');
    expect(problema).toMatchObject({ day: 'mon', value: '25:00' });
  });

  it('revisa tambien el `to`', () => {
    expect(checkSchedule({ mon: [{ from: '11:00', to: '11:70' }] })?.kind).toBe(
      'bad_time',
    );
  });

  it('rechaza un tramo que no dura nada', () => {
    // `10:00` a `10:00` no es "cerrado" ni "24 horas": es un error de carga, y
    // adivinar cual de las dos cosas quiso decir seria peor que rechazarlo.
    const problema = checkSchedule({ wed: [{ from: '10:00', to: '10:00' }] });

    expect(problema?.kind).toBe('empty_range');
  });

  it('rechaza mas tramos que el maximo', () => {
    const cinco = Array.from({ length: MAX_RANGES_PER_DAY + 1 }, (_, i) => ({
      from: `0${String(i)}:00`,
      to: `0${String(i)}:30`,
    }));

    expect(checkSchedule({ thu: cinco })?.kind).toBe('too_many');
  });

  it('rechaza dos tramos que se solapan', () => {
    expect(
      checkSchedule({
        fri: [
          { from: '11:00', to: '16:00' },
          { from: '15:00', to: '19:00' },
        ],
      })?.kind,
    ).toBe('overlap');
  });

  it('rechaza el mismo tramo dos veces', () => {
    expect(
      checkSchedule({
        fri: [
          { from: '11:00', to: '15:00' },
          { from: '11:00', to: '15:00' },
        ],
      })?.kind,
    ).toBe('overlap');
  });

  it('rechaza un tramo contenido en otro', () => {
    // El caso que mas facil se cuela: el chico queda tapado por el grande y una
    // comparacion ingenua no lo ve.
    expect(
      checkSchedule({
        sat: [
          { from: '08:00', to: '23:00' },
          { from: '12:00', to: '13:00' },
        ],
      })?.kind,
    ).toBe('overlap');
  });

  it('detecta el solapamiento con un tramo que cruza la medianoche', () => {
    // `22:00`-`02:00` ocupa el final del dia y el principio. Un tramo a las
    // `01:00` choca con su segunda mitad, y sin partir los intervalos esto
    // pasaria desapercibido.
    expect(
      checkSchedule({
        sun: [
          { from: '22:00', to: '02:00' },
          { from: '01:00', to: '03:00' },
        ],
      })?.kind,
    ).toBe('overlap');
  });

  it('y tambien con la primera mitad del que cruza', () => {
    expect(
      checkSchedule({
        sun: [
          { from: '22:00', to: '02:00' },
          { from: '21:00', to: '23:00' },
        ],
      })?.kind,
    ).toBe('overlap');
  });

  it('un tramo que cruza la medianoche no choca con uno de la tarde', () => {
    // El contraste del caso de arriba: partir el intervalo no puede inventar
    // solapamientos donde no hay.
    expect(
      checkSchedule({
        sun: [
          { from: '22:00', to: '02:00' },
          { from: '11:00', to: '15:00' },
        ],
      }),
    ).toBeNull();
  });

  it('informa el dia donde esta el problema', () => {
    const problema = checkSchedule({
      mon: [{ from: '11:00', to: '15:00' }],
      thu: [
        { from: '11:00', to: '16:00' },
        { from: '15:00', to: '19:00' },
      ],
    });

    // El `pointer` del 400 se arma con esto, asi que el dia tiene que ser el
    // que falla y no el primero que se reviso.
    expect(problema).toMatchObject({ kind: 'overlap', day: 'thu' });
  });
});
