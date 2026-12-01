import { dayNum } from "../dates.ts";
import type { Asset, AssetKind, Point } from "../types.ts";

// Salud de los precios: para cada activo, de qué día es su último precio y si
// eso es lo esperable. No descarga nada; solo mira lo que hay guardado.

export type HealthStatus = "ok" | "late" | "failed" | "manual" | "none";

/** Último intento de descarga que salió mal. */
export type Failure = { at: string; message: string };

export type PriceHealth = {
  status: HealthStatus;
  price: number | null;
  priceDate: string | null;
  /** Días naturales desde el último precio. */
  ageDays: number | null;
  /** Sesiones ya cerradas que deberían tener precio y no lo tienen. */
  missed: number;
  /** Última descarga correcta. */
  fetchedAt: string | null;
  /** Solo si el último intento falló después de la última descarga correcta. */
  failure: Failure | null;
};

/**
 * Sesiones sin precio que se toleran antes de avisar. Los cotizados admiten un
 * festivo; los fondos publican su valor liquidativo con uno a tres días de
 * retraso; las criptomonedas cotizan todos los días.
 */
const TOLERANCE: Record<AssetKind, number> = { crypto: 0, stock: 1, etf: 1, bond: 1, other: 1, fund: 3 };

// El día 0 (1970-01-01) fue jueves.
const weekday = (day: number) => (((day + 4) % 7) + 7) % 7;
const isWeekday = (day: number) => {
  const w = weekday(day);
  return w !== 0 && w !== 6;
};

// ── Festivos de las bolsas ────────────────────────────────────────────────
// Sin ellos, Semana Santa (viernes y lunes) o Navidad daban un falso «precio
// atrasado». eu: Xetra, BME y el BCE (calendario TARGET, más el 24 y el 31 de
// diciembre en las bolsas) · us: NYSE y Nasdaq.

export type Calendar = "eu" | "us" | "fx";

/** Domingo de Pascua (algoritmo gregoriano anónimo), como número de día. */
function easter(year: number): number {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return ymd(year, month, day);
}
const ymd = (y: number, m: number, d: number) => Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
/** El n-ésimo día de la semana `w` (0 domingo) del mes; n = -1, el último. */
function nth(y: number, m: number, w: number, n: number): number {
  if (n > 0) {
    const first = ymd(y, m, 1);
    return first + ((w - weekday(first) + 7) % 7) + (n - 1) * 7;
  }
  const last = ymd(y, m + 1, 1) - 1;
  return last - ((weekday(last) - w + 7) % 7);
}
/** En EE. UU. un festivo en sábado se cierra el viernes; en domingo, el lunes. */
const observed = (day: number) => (weekday(day) === 6 ? day - 1 : weekday(day) === 0 ? day + 1 : day);

const holidayCache = new Map<string, Set<number>>();
function holidays(cal: Calendar, year: number): Set<number> {
  const key = `${cal}${year}`;
  const hit = holidayCache.get(key);
  if (hit) return hit;
  const e = easter(year);
  const out = new Set<number>();
  if (cal === "us") {
    out.add(observed(ymd(year, 1, 1)));
    out.add(nth(year, 1, 1, 3)); // Martin Luther King
    out.add(nth(year, 2, 1, 3)); // Presidentes
    out.add(e - 2); // Viernes Santo
    out.add(nth(year, 5, 1, -1)); // Memorial Day
    if (year >= 2022) out.add(observed(ymd(year, 6, 19))); // Juneteenth
    out.add(observed(ymd(year, 7, 4)));
    out.add(nth(year, 9, 1, 1)); // Labor Day
    out.add(nth(year, 11, 4, 4)); // Acción de Gracias
    out.add(observed(ymd(year, 12, 25)));
  } else {
    for (const d of [ymd(year, 1, 1), e - 2, e + 1, ymd(year, 5, 1), ymd(year, 12, 25), ymd(year, 12, 26)]) out.add(d);
    if (cal === "eu") {
      out.add(ymd(year, 12, 24));
      out.add(ymd(year, 12, 31));
    }
  }
  holidayCache.set(key, out);
  return out;
}
const isSession = (day: number, cal: Calendar) => isWeekday(day) && !holidays(cal, new Date(day * 86_400_000).getUTCFullYear()).has(day);

/** Qué calendario sigue un activo: el de EE. UU. si cotiza en dólares (o en Nasdaq). */
export const calendarOf = (asset: Pick<Asset, "priceSource"> & { currency?: string }): Calendar =>
  asset.priceSource === "nasdaq" || asset.currency === "USD" ? "us" : "eu";

/**
 * Sesiones estrictamente entre dos fechas: la de hoy aún no tiene cierre y no
 * cuenta. `everyDay` (criptomonedas) cuenta todos los días; si no, los laborables
 * que no son festivo en el calendario dado.
 */
export function sessionsBetween(from: string, to: string, everyDay: boolean, cal: Calendar = "eu"): number {
  let n = 0;
  for (let d = dayNum(from) + 1; d < dayNum(to); d++) if (everyDay || isSession(d, cal)) n++;
  return n;
}

/**
 * Si una fuente cuyo último precio es de `lastDate` va con retraso: ya hay sesiones
 * cerradas después de ese día. En los fondos, más de las que tarda en publicarse su
 * valor liquidativo. No es el aviso de «atrasado» (ese tolera un festivo): sirve para
 * decidir si merece la pena preguntar a la fuente de respaldo.
 */
export const sourceBehind = (asset: Pick<Asset, "kind" | "priceSource"> & { currency?: string }, lastDate: string, today: string): boolean =>
  sessionsBetween(lastDate, today, asset.kind === "crypto", calendarOf(asset)) > (asset.kind === "fund" ? TOLERANCE.fund : 0);

export function parseFailure(raw: string | undefined): Failure | null {
  if (!raw) return null;
  try {
    const f = JSON.parse(raw) as Partial<Failure>;
    return typeof f.at === "string" && typeof f.message === "string" ? { at: f.at, message: f.message } : null;
  } catch {
    return null;
  }
}

export function priceHealth(
  asset: Pick<Asset, "kind" | "priceSource"> & { currency?: string },
  prices: Point[] | undefined,
  fetchedAt: string | null,
  failed: Failure | null,
  today: string,
): PriceHealth {
  const last = prices?.length ? prices[prices.length - 1]! : null;
  const priceDate = last?.[0] ?? null;
  const ageDays = priceDate ? Math.max(0, dayNum(today) - dayNum(priceDate)) : null;
  const missed = priceDate ? sessionsBetween(priceDate, today, asset.kind === "crypto", calendarOf(asset)) : 0;
  const failure = failed && (!fetchedAt || failed.at > fetchedAt) ? failed : null;
  const base = { price: last?.[1] ?? null, priceDate, ageDays, missed, fetchedAt: fetchedAt || null, failure };

  if (asset.priceSource === "manual") return { ...base, failure: null, status: priceDate ? "manual" : "none" };
  if (failure) return { ...base, status: "failed" };
  if (!priceDate) return { ...base, status: "none" };
  return { ...base, status: missed > TOLERANCE[asset.kind] ? "late" : "ok" };
}

/** Tipo de cambio del BCE: se publica cada día hábil; se tolera un festivo. */
export function fxHealth(points: Point[] | undefined, today: string): { date: string | null; rate: number | null; late: boolean } {
  const last = points?.length ? points[points.length - 1]! : null;
  if (!last) return { date: null, rate: null, late: true };
  return { date: last[0], rate: last[1], late: sessionsBetween(last[0], today, false, "fx") > 1 };
}

/** Un activo necesita atención si su precio no se está actualizando solo y al día. */
export const needsAttention = (h: PriceHealth): boolean => h.status !== "ok";

// ── Splits que faltan ─────────────────────────────────────────────────────

/** Factores de split habituales (y sus inversos, las agrupaciones). */
const SPLIT_FACTORS = [2, 3, 4, 5, 8, 10, 15, 20, 25, 50, 100];

/**
 * Activos cuyo histórico no casa con el precio al que operaste por un factor de
 * split: comprabas a 1.200 y el histórico de ese día dice 120. Suele ser un split
 * que la app no conoce, y entonces las unidades y el valor de la posición están
 * mal. No depende de ninguna fuente de precios: compara tus operaciones con lo
 * guardado. Devuelve el factor que más se repite por activo.
 */
export function splitMismatches(
  txs: Array<{ type: string; assetId: string | null; date: string; price: number | null }>,
  closeOn: (assetId: string, date: string) => number | null,
  splitFactor: (assetId: string, date: string) => number,
  isFund: (assetId: string) => boolean,
): Map<string, number> {
  const votes = new Map<string, Map<number, number>>();
  for (const t of txs) {
    if ((t.type !== "buy" && t.type !== "sell") || !t.assetId || !t.price || isFund(t.assetId)) continue;
    const close = closeOn(t.assetId, t.date);
    if (!close) continue;
    // El precio de la operación en unidades de hoy, como el histórico.
    const ratio = t.price / splitFactor(t.assetId, t.date) / close;
    const factor = SPLIT_FACTORS.find((k) => Math.abs(ratio / k - 1) < 0.12) ?? SPLIT_FACTORS.find((k) => Math.abs(ratio * k - 1) < 0.12);
    if (!factor) continue;
    const signed = ratio > 1 ? factor : 1 / factor;
    const v = votes.get(t.assetId) ?? new Map<number, number>();
    v.set(signed, (v.get(signed) ?? 0) + 1);
    votes.set(t.assetId, v);
  }
  const out = new Map<string, number>();
  for (const [id, v] of votes) out.set(id, [...v.entries()].sort((a, b) => b[1] - a[1])[0]![0]);
  return out;
}
