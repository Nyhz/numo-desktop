// Reglas fiscales que cambian con el tiempo. Cada una lleva la fecha desde la
// que rige: cuando una cambie se añade un tramo nuevo, nunca se edita uno
// anterior, y así lo ya registrado se sigue calculando con la regla de su día.

/**
 * Retención a cuenta del IRPF sobre dividendos e intereses pagados en España
 * (rendimientos del capital mobiliario), por fecha de cobro. Del más reciente
 * al más antiguo.
 */
const RETENCION_ES: ReadonlyArray<readonly [from: string, rate: number]> = [
  ["2016-01-01", 0.19],
  ["2015-07-12", 0.195],
  ["2015-01-01", 0.2],
  ["2012-01-01", 0.21],
  ["2010-01-01", 0.19],
  ["2007-01-01", 0.18],
];

/** Tipo de retención en España que se aplicaba (o se aplica) en esa fecha. */
export const withholdingRate = (date: string): number => RETENCION_ES.find(([from]) => date >= from)?.[1] ?? RETENCION_ES[RETENCION_ES.length - 1]![1];

/**
 * Parte del saldo positivo de dividendos e intereses de un ejercicio con la que
 * se pueden compensar pérdidas de ventas en la base del ahorro (25 % desde 2018).
 */
export const crossLimit = (year: number): number => (year >= 2018 ? 0.25 : year === 2017 ? 0.2 : year === 2016 ? 0.15 : year === 2015 ? 0.1 : 0);

/** Ejercicios siguientes en los que se puede compensar una pérdida. */
export const CARRY_YEARS = 4;
