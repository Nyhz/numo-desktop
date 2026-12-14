import { addDays, dayNum, isIsoDate, isoOf } from "../../shared/dates.ts";
import type { Point } from "../../shared/types.ts";
import type { Meta, Op } from "./backend.ts";
import { xetraPrices, yahooChart } from "./market.ts";

// Índice de referencia con el que comparar la rentabilidad de la cartera: uno de
// la lista, a elegir en el gráfico. Un índice en sí no tiene cotización pública: se
// usa un ETF de acumulación que lo replica y cotiza en euros en Xetra (dividendos
// dentro, como en la rentabilidad de la cartera). A la bolsa solo viaja el ISIN del
// ETF; nada de la cartera. También se puede comparar con un activo propio (ver
// `assetBenchmark`), y eso no descarga nada.

type Get = (url: string) => Promise<string>;

/**
 * `since`: desde cuándo se pide el histórico. Del MSCI World es su primer cierre en
 * Xetra; de los demás, el lanzamiento del ETF, que puede adelantarse unos días a su
 * primera sesión (ver `SINCE_SLACK`).
 */
export type Benchmark = { id: string; label: string; isin: string; symbol: string; currency: string; since: string };

export const BENCHMARKS: readonly Benchmark[] = [
  // iShares Core MSCI World UCITS ETF (Acc)
  { id: "msci-world", label: "MSCI World", isin: "IE00B4L5Y983", symbol: "EUNL.DE", currency: "EUR", since: "2009-10-14" },
  // iShares MSCI ACWI UCITS ETF (Acc)
  { id: "msci-acwi", label: "MSCI ACWI", isin: "IE00B6R52259", symbol: "IUSQ.DE", currency: "EUR", since: "2011-10-21" },
  // iShares Core S&P 500 UCITS ETF (Acc)
  { id: "sp-500", label: "S&P 500", isin: "IE00B5BMR087", symbol: "SXR8.DE", currency: "EUR", since: "2010-05-19" },
  // iShares Core EURO STOXX 50 UCITS ETF (Acc)
  { id: "euro-stoxx-50", label: "Euro Stoxx 50", isin: "IE00B53L3W79", symbol: "SXRT.DE", currency: "EUR", since: "2010-01-26" },
  // iShares Core MSCI EM IMI UCITS ETF (Acc)
  { id: "emergentes", label: "Emergentes", isin: "IE00BKM4GZ66", symbol: "IS3N.DE", currency: "EUR", since: "2014-05-30" },
];

/** El de siempre, y el que se usa mientras no se elija otro. */
export const BENCHMARK = BENCHMARKS[0]!;

// Van en `meta` y no en `prices`: no son activos del usuario.
export const benchKey = (id: string) => `bench:${id}`;
export const benchFetched = (id: string) => `fetched:bench:${id}`;
export const BENCH_KEY = benchKey(BENCHMARK.id);
export const BENCH_FETCHED = benchFetched(BENCHMARK.id);

// ── Con qué se compara ─────────────────────────────────────────────────────
// Lo elegido se guarda como texto: «idx:<id>» (un índice de la lista),
// «asset:<id>» (un activo propio) o «none» (sin comparar).

export type BenchChoice = { kind: "index"; def: Benchmark } | { kind: "asset"; assetId: string } | { kind: "none" };
export const DEFAULT_CHOICE = `idx:${BENCHMARK.id}`;

export function parseChoice(raw: string | null | undefined): BenchChoice {
  if (raw === "none") return { kind: "none" };
  if (raw?.startsWith("asset:") && raw.length > 6) return { kind: "asset", assetId: raw.slice(6) };
  const def = raw?.startsWith("idx:") ? BENCHMARKS.find((b) => b.id === raw.slice(4)) : undefined;
  return { kind: "index", def: def ?? BENCHMARK };
}

/**
 * Un activo propio como referencia: sus cierres guardados, pasados a euros con el
 * cambio de cada día (el del BCE o, si no hay, el último conocido), para compararlo
 * en la misma moneda que la cartera. `fx` da las unidades de la divisa por euro.
 */
export const assetBenchmark = (prices: Point[] | undefined, currency: string, fx: (currency: string, day: number) => number): Point[] =>
  (prices ?? []).filter(([, v]) => v > 0).map(([date, v]) => [date, currency === "EUR" ? v : v / fx(currency, dayNum(date))] as Point);

/** Lo guardado: los cierres y desde qué fecha se pidieron (el ETF puede no tener sesión ese día). */
export type StoredBenchmark = { from: string; points: Point[] };

export function parseBenchmark(raw: string | undefined): StoredBenchmark | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as { from?: unknown; points?: unknown };
    if (typeof d.from !== "string" || !isIsoDate(d.from) || !Array.isArray(d.points)) return null;
    const points = merge([], d.points as Point[]);
    return points.length ? { from: d.from, points } : null;
  } catch {
    return null;
  }
}

/** Une dos series (manda la segunda), sin cierres no válidos y en orden. */
const merge = (a: Point[], b: Point[]): Point[] =>
  [...new Map([...a, ...b.filter((p) => Array.isArray(p) && typeof p[0] === "string" && isIsoDate(p[0]) && typeof p[1] === "number" && Number.isFinite(p[1]) && p[1] > 0)]).entries()].sort((x, y) => x[0].localeCompare(y[0]));

// Más de estos días sin cierres es un hueco en el histórico, no un puente
// (los festivos encadenados con un fin de semana no pasan de seis).
const MAX_GAP = 10;
// Lo que puede tardar un ETF en tener su primera sesión desde su `since`.
const SINCE_SLACK = 45;

/**
 * Desde dónde tiene que estar completo un histórico pedido desde `from`. Si se pidió
 * desde el principio del ETF, desde su primer cierre (antes no cotizaba); si ese
 * cierre tarda demasiado, es que falta el principio y se exige desde `from`.
 */
const origin = (def: Benchmark, from: string, points: Point[]): string =>
  from <= def.since && points.length && dayNum(points[0]![0]) - dayNum(def.since) <= SINCE_SLACK ? points[0]![0] : from;

/** Tramos de más de MAX_GAP días sin ningún cierre entre `start` y `end`. */
function holes(points: Point[], start: string, end: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let prev = start;
  for (const d of [...points.map((p) => p[0]), end]) {
    if (dayNum(d) - dayNum(prev) > MAX_GAP) out.push([prev, d]);
    prev = d;
  }
  return out;
}

/** Día local de una marca de tiempo guardada ("" si no es válida). */
function localDay(stamp: string | undefined): string {
  const d = new Date(stamp ?? "");
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Descarga lo que falte del índice para cubrir desde `first` (la primera operación)
 * hasta hoy y devuelve los cambios a guardar. Como mucho una vez al día: si ya se
 * bajó hoy, no pide nada. Falla si no consigue el histórico entero, y entonces no
 * hay nada que guardar: quien llama decide qué hacer.
 */
export async function syncBenchmark(meta: Meta, get: Get, first: string, today: string, def: Benchmark = BENCHMARK): Promise<Op[]> {
  // Diez días de margen: la base de la comparación es el último cierre en esa fecha o antes.
  const need = addDays(first, -MAX_GAP);
  const start = need < def.since ? def.since : need;
  const have = parseBenchmark(meta[benchKey(def.id)]);
  const keep = have && have.from <= start && !holes(have.points, origin(def, have.from, have.points), have.points[have.points.length - 1]![0]).length ? have : null;
  if (keep && localDay(meta[benchFetched(def.id)]) >= today) return [];
  const base = keep?.points ?? [];
  const lo = keep?.from ?? start;
  // Con histórico guardado solo se repasan los últimos días (el de hoy llega a medias).
  const from = keep ? addDays(base[base.length - 1]![0], -7) : start;
  let points: Point[];
  try {
    const got = await xetraPrices(get, def.isin, from, today);
    if (!got.length) throw new Error("no devuelve precios");
    points = merge(base, got);
    // La bolsa responde a veces «sin datos», o con solo el final, a un tramo que sí los tiene, y
    // a la misma pregunta repite la misma respuesta: cada hueco se pide otra vez, él solo y
    // desde unos días antes para que la petición no coincida con la que falló. Tres intentos.
    for (const back of [3, 5, 8]) {
      for (const [a, b] of holes(points, origin(def, lo, points), today)) points = merge(points, await xetraPrices(get, def.isin, addDays(a, -back), b));
    }
    if (holes(points, origin(def, lo, points), today).length) throw new Error("histórico incompleto");
  } catch {
    // Mismo respaldo que los activos: Yahoo, con el símbolo del ETF en Xetra.
    const q = await yahooChart(get, def.symbol, from, today);
    points = q.currency === def.currency ? merge(base, q.points) : [];
    // Antes nada que un histórico con huecos: el gráfico los dibujaría como tramos planos.
    if (!q.points.length || holes(points, origin(def, lo, points), today).length) throw new Error("El índice de referencia no se ha podido descargar entero");
  }
  return [
    { op: "meta", key: benchKey(def.id), value: JSON.stringify({ from: lo, points } satisfies StoredBenchmark) },
    { op: "meta", key: benchFetched(def.id), value: new Date().toISOString() },
  ];
}

/**
 * Rentabilidad acumulada del índice, en %, en las fechas del gráfico (0 en la
 * primera). Los días sin sesión repiten el último cierre. null si no hay cierre
 * en la primera fecha o antes, o si el histórico se queda corto por algún extremo:
 * mejor no comparar que dibujar una línea plana.
 */
export function benchmarkReturns(points: Point[], dates: string[]): number[] | null {
  const out: number[] = [];
  let j = 0;
  let last: Point | null = null;
  let base = 0;
  for (const date of dates) {
    while (j < points.length && points[j]![0] <= date) last = points[j++]!;
    if (!last) return null;
    if (!out.length) {
      if (dayNum(date) - dayNum(last[0]) > MAX_GAP) return null;
      base = last[1];
    }
    out.push((last[1] / base - 1) * 100);
  }
  if (!last || dayNum(dates[dates.length - 1]!) - dayNum(last[0]) > MAX_GAP) return null;
  return out;
}

// ── Cartera de ejemplo ─────────────────────────────────────────────────────
// Allí no hay red: el índice es inventado, como todo lo demás, y no se guarda.

/** Número entre 0 y 1 que solo depende de `n`. */
function unit(n: number): number {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

/**
 * Índice inventado en días laborables. La variación de cada día sale de su fecha,
 * no del día anterior: la curva es la misma se pida desde donde se pida.
 */
export function exampleBenchmark(from: string, to: string, id: string = BENCHMARK.id): Point[] {
  // Cada índice de la lista, con su propia curva: al elegir otro en la cartera de ejemplo se nota.
  const which = Math.max(0, BENCHMARKS.findIndex((b) => b.id === id));
  const [drift, vol] = [0.085 - which * 0.008, 0.12 + which * 0.012];
  const out: Point[] = [];
  let p = 100;
  // Unos días antes, para que haya cierre aunque `from` caiga en fin de semana.
  for (let d = dayNum(from) - 4; d <= dayNum(to); d++) {
    const dow = new Date(d * 86_400_000).getUTCDay();
    if (dow === 0 || dow === 6) continue;
    // El desplazamiento está elegido para que el tramo de estos años parezca un índice corriente.
    const n = 2 * (d + 224_000 + which * 7_919);
    const gauss = Math.sqrt(-2 * Math.log(unit(n) + 1e-12)) * Math.cos(2 * Math.PI * unit(n + 1));
    p *= Math.exp((drift - (vol * vol) / 2) / 252 + (vol / Math.sqrt(252)) * gauss);
    out.push([isoOf(d), Math.round(p * 10000) / 10000]);
  }
  return out;
}
