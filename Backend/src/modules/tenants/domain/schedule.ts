/**
 * Horarios de atencion de una sucursal.
 *
 * El documento solo decia "horarios (jsonb)", asi que la forma la fija esta
 * fase. Es:
 *
 *     { "mon": [{ "from": "11:00", "to": "15:00" },
 *               { "from": "19:30", "to": "00:30" }], ... }
 *
 * **Un arreglo por dia y no un rango unico**, porque la rotiseria tipica cierra
 * a la tarde: el turno partido es el caso normal, no la excepcion. Un dia
 * ausente o con arreglo vacio significa cerrado.
 *
 * **Un `to` menor o igual al `from` cruza la medianoche**: `19:30`-`00:30` es
 * viernes a la noche hasta la madrugada del sabado. Sin esa regla no se podria
 * expresar el horario mas rentable del negocio.
 *
 * docs/Backend: "Modelo de datos" (branches).
 */

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

export type Weekday = (typeof WEEKDAYS)[number];

export interface TimeRange {
  /** `HH:MM` en 24 horas. */
  readonly from: string;
  readonly to: string;
}

export type Schedule = Partial<Record<Weekday, readonly TimeRange[]>>;

/**
 * Tramos por dia.
 *
 * Cuatro alcanza para mediodia, noche y dos excepciones. El limite existe para
 * que un cliente con un bug no escriba miles de tramos en el jsonb.
 */
export const MAX_RANGES_PER_DAY = 4;

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** `HH:MM` a minutos desde la medianoche. `null` si el formato no sirve. */
export function parseTime(value: string): number | null {
  const match = TIME.exec(value);

  if (match === null) return null;

  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Un tramo como uno o dos intervalos de minutos.
 *
 * Los que cruzan la medianoche se parten en dos: `[from, 1440)` y `[0, to)`.
 * Partirlos es lo que permite detectar solapamientos sin casos especiales mas
 * adelante.
 */
function toIntervals(range: TimeRange): [number, number][] {
  const from = parseTime(range.from);
  const to = parseTime(range.to);

  if (from === null || to === null) return [];

  // `to <= from` cruza la medianoche. El `===` entra aca a proposito: un tramo
  // de `10:00` a `10:00` no es "cerrado" ni "24 horas", es un error de carga, y
  // se rechaza mas abajo por quedar vacio.
  if (to <= from)
    return [
      [from, 1440],
      [0, to],
    ];

  return [[from, to]];
}

/** Por que un horario no sirve. */
export type ScheduleProblem =
  | { readonly kind: 'bad_time'; readonly day: Weekday; readonly value: string }
  | { readonly kind: 'empty_range'; readonly day: Weekday; readonly value: string }
  | { readonly kind: 'too_many'; readonly day: Weekday }
  | { readonly kind: 'overlap'; readonly day: Weekday };

/**
 * Revisa el horario completo. Devuelve el primer problema, o `null`.
 *
 * Los solapamientos se rechazan porque un tramo duplicado o encimado no tiene
 * una lectura obvia: el frontend tendria que decidir si suma, si gana el
 * primero o si gana el ultimo, y cada pantalla elegiria distinto. Es mejor que
 * no se pueda guardar.
 */
export function checkSchedule(schedule: Schedule): ScheduleProblem | null {
  for (const day of WEEKDAYS) {
    const ranges = schedule[day];

    if (ranges === undefined || ranges.length === 0) continue;

    if (ranges.length > MAX_RANGES_PER_DAY) return { kind: 'too_many', day };

    const intervals: [number, number][] = [];

    for (const range of ranges) {
      if (parseTime(range.from) === null) {
        return { kind: 'bad_time', day, value: range.from };
      }
      if (parseTime(range.to) === null) {
        return { kind: 'bad_time', day, value: range.to };
      }
      if (range.from === range.to) {
        return { kind: 'empty_range', day, value: range.from };
      }

      intervals.push(...toIntervals(range));
    }

    intervals.sort((a, b) => a[0] - b[0]);

    let finAnterior = -1;

    for (const [inicio, fin] of intervals) {
      // El fin es exclusivo, asi que `11:00`-`15:00` y `15:00`-`19:00` NO se
      // solapan: son dos tramos pegados, que es como se carga un horario
      // corrido partido en dos por comodidad.
      if (inicio < finAnterior) return { kind: 'overlap', day };

      finAnterior = fin;
    }
  }

  return null;
}

/** Mensaje para el cuerpo del 400. */
export function describeScheduleProblem(problem: ScheduleProblem): string {
  switch (problem.kind) {
    case 'bad_time':
      return `El horario "${problem.value}" del ${problem.day} no tiene formato HH:MM.`;
    case 'empty_range':
      return `El tramo que empieza y termina a las ${problem.value} del ${problem.day} no dura nada.`;
    case 'too_many':
      return `El ${problem.day} tiene mas de ${String(MAX_RANGES_PER_DAY)} tramos.`;
    case 'overlap':
      return `Los tramos del ${problem.day} se solapan.`;
  }
}
