import { addDays, dayNum, isIsoDate, isoOf, todayIso } from "../../shared/dates.ts";
import { sourceBehind } from "../../shared/engine/health.ts";
import { SOURCE_BY_ISIN, type AppState, type AssetKind, type Point, type PriceSource } from "../../shared/types.ts";
import type { Meta, Op } from "./backend.ts";

// Datos de mercado: cotizaciones (Deutsche Börse, BME, Nasdaq, fundinfo, Binance,
// con Yahoo Finance y Financial Times de respaldo),
// el valor del plan en Indexa Capital y los tipos de referencia del BCE.
// A los servicios de mercado solo viajan símbolos y divisas; nunca importes,
// posiciones ni nombres de cuenta. Indexa es la cuenta del propio usuario: de su
// respuesta solo se guarda el precio y la fecha de cada instrumento.

type Get = (url: string) => Promise<string>;

const FRESH_MS = 6 * 3600_000;
const YAHOO_LIMIT = "Yahoo está limitando las peticiones";
const PRIMARY_NAME = { xetra: "Deutsche Börse", bme: "BME", nasdaq: "Nasdaq", fundinfo: "fundinfo" } as const;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Algunas bolsas cotizan en céntimos de su divisa.
const MINOR: Record<string, [string, number]> = {
  GBp: ["GBP", 100],
  GBX: ["GBP", 100],
  ZAc: ["ZAR", 100],
  ILA: ["ILS", 100],
};

const KIND: Record<string, AssetKind> = {
  EQUITY: "stock",
  ETF: "etf",
  MUTUALFUND: "fund",
  CRYPTOCURRENCY: "crypto",
};

export type Quote = {
  symbol: string;
  name: string;
  kind: AssetKind;
  currency: string;
  exchange: string;
  points: Point[];
  splits: Point[];
};

type YahooChart = {
  chart: {
    error: { description?: string } | null;
    result: Array<{
      meta: {
        currency?: string;
        symbol: string;
        instrumentType?: string;
        longName?: string;
        shortName?: string;
        fullExchangeName?: string;
        gmtoffset?: number;
        regularMarketPrice?: number;
        regularMarketTime?: number;
      };
      timestamp?: number[];
      events?: { splits?: Record<string, { date: number; numerator: number; denominator: number }> };
      indicators: { quote: Array<{ close?: Array<number | null> }> };
    }> | null;
  };
};

/** Interpreta la respuesta del gráfico de Yahoo. Separado de la red para poder probarlo. */
export function parseYahooChart(json: string): Quote {
  const data = JSON.parse(json) as YahooChart;
  const r = data.chart?.result?.[0];
  if (!r) throw new Error(data.chart?.error?.description ?? "Símbolo no encontrado");
  const [currency, divisor] = MINOR[r.meta.currency ?? ""] ?? [(r.meta.currency ?? "EUR").toUpperCase(), 1];
  const offset = r.meta.gmtoffset ?? 0;
  // La fecha de la sesión es la local de la bolsa, no la UTC.
  const dateOf = (ts: number) => new Date((ts + offset) * 1000).toISOString().slice(0, 10);
  const closes = r.indicators?.quote?.[0]?.close ?? [];
  const byDate = new Map<string, number>();
  (r.timestamp ?? []).forEach((ts, i) => {
    const c = closes[i];
    // Yahoo deja huecos nulos en festivos y sesiones sin negociación: se saltan.
    if (typeof c === "number" && Number.isFinite(c) && c > 0) byDate.set(dateOf(ts), c / divisor);
  });
  // La vela de la última sesión llega con cierre nulo hasta que Yahoo la consolida
  // (horas después del cierre). Su precio sí viene en los metadatos: se usa ese.
  const { regularMarketPrice: last, regularMarketTime: lastAt } = r.meta;
  if (typeof last === "number" && last > 0 && typeof lastAt === "number") {
    const day = dateOf(lastAt);
    const newest = [...byDate.keys()].sort().pop();
    if (!byDate.has(day) && (!newest || day > newest)) byDate.set(day, last / divisor);
  }
  const splits: Point[] = Object.values(r.events?.splits ?? {})
    .filter((s) => s.numerator > 0 && s.denominator > 0)
    .map((s) => [dateOf(s.date), s.numerator / s.denominator] as Point)
    .sort((a, b) => a[0].localeCompare(b[0]));
  return {
    symbol: r.meta.symbol,
    name: r.meta.longName ?? r.meta.shortName ?? r.meta.symbol,
    kind: KIND[r.meta.instrumentType ?? ""] ?? "other",
    currency,
    exchange: r.meta.fullExchangeName ?? "",
    points: [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    splits,
  };
}

/** Cierres diarios de un símbolo entre dos fechas (ambas incluidas). */
export async function yahooChart(get: Get, symbol: string, from: string, to: string): Promise<Quote> {
  const p1 = dayNum(from) * 86400;
  const p2 = (dayNum(to) + 1) * 86400;
  return parseYahooChart(
    await get(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${p1}&period2=${p2}&interval=1d&events=split`,
    ),
  );
}

// ── Financial Times: valor liquidativo de fondos por ISIN ──────────────────

const FT = "https://markets.ft.com";
const FT_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const ftNumber = (raw: string) => Number.parseFloat(raw.trim().replace(/,/g, ""));
const ftMonth = (name: string) => FT_MONTHS.indexOf(name.slice(0, 3).toLowerCase());
const iso = (y: string, m: number, d: string) => `${y}-${String(m + 1).padStart(2, "0")}-${d.padStart(2, "0")}`;

/** Último valor liquidativo de la ficha de un fondo en FT. Falla si no hay un precio usable. */
export function parseFtQuote(html: string): { price: number; currency: string; date: string | null; xid: string | null; name: string | null } {
  const m = /Price \(([A-Za-z]{3})\)<\/span><span class="mod-ui-data-list__value">\s*([\d,]+\.\d+)/.exec(html);
  if (!m) throw new Error("FT no muestra precio para este ISIN");
  const price = ftNumber(m[2]!);
  if (!(price > 0)) throw new Error("FT devuelve un precio no válido");
  // La ficha trae dos «as of»: el del valor liquidativo y el de la propia página. Vale el más antiguo.
  const dates = [...html.matchAll(/as of\s+([A-Za-z]{3,})\s+(\d{1,2})\s+(\d{4})/g)]
    .map((m) => (ftMonth(m[1]!) >= 0 ? iso(m[3]!, ftMonth(m[1]!), m[2]!) : ""))
    .filter(Boolean)
    .sort();
  // El identificador interno de FT viene en un bloque de configuración, a veces con las comillas escapadas.
  const xid = /(?:&quot;|")xid(?:&quot;|"):(?:&quot;|")(\d+)/.exec(html)?.[1] ?? null;
  const name = /mod-tearsheet-overview__header__name[^>]*>([^<]+)</.exec(html)?.[1]?.trim().replace(/&amp;/g, "&") ?? null;
  return { price, currency: m[1]!.toUpperCase(), date: dates[0] ?? null, xid, name };
}

/** Histórico de FT: filas con fecha y cuatro cifras (apertura, máximo, mínimo, cierre). */
export function parseFtHistory(body: string): Point[] {
  let html = body;
  try {
    html = (JSON.parse(body) as { html?: string }).html ?? "";
  } catch {
    // Algunas respuestas llegan ya como HTML.
  }
  const out = new Map<string, number>();
  for (const row of html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
    const d = /([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})/.exec(row[1]!);
    const month = d ? ftMonth(d[1]!) : -1;
    if (!d || month < 0) continue;
    const nums = [...row[1]!.matchAll(/<td>\s*([\d,]+\.\d+)\s*<\/td>/g)].map((x) => ftNumber(x[1]!));
    if (nums.length >= 4 && nums[3]! > 0) out.set(iso(d[3]!, month, d[2]!), nums[3]!);
  }
  return [...out.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

/** Precios de un fondo en FT: el último y, si hace falta rellenar un hueco, el histórico desde `from`. */
export async function ftPrices(get: Get, isin: string, currency: string, from: string | null, today: string): Promise<Point[]> {
  const quote = parseFtQuote(await get(`${FT}/data/funds/tearsheet/summary?s=${encodeURIComponent(`${isin}:${currency}`)}`));
  if (quote.currency !== currency) throw new Error(`FT lo cotiza en ${quote.currency}, no en ${currency}`);
  const points: Point[] = [[quote.date ?? today, quote.price]];
  if (from && quote.xid && from < (quote.date ?? today)) {
    const d = (x: string) => x.replace(/-/g, "/");
    try {
      points.unshift(...parseFtHistory(await get(`${FT}/data/equities/ajax/get-historical-prices?startDate=${d(from)}&endDate=${d(today)}&symbol=${quote.xid}`)));
    } catch {
      // Sin histórico se conserva al menos el último valor liquidativo.
    }
  }
  return points;
}

// ── Bolsas: los datos que publican en sus propias webs (sin clave ni cupo) ──
// No son APIs documentadas: son los servicios que usan sus páginas. Por eso cada
// activo tiene además un respaldo (Yahoo) por si la bolsa cambia algo.

const XETRA = "https://api.live.deutsche-boerse.com/v1";
const BME = "https://apiweb.bolsasymercados.es/Market/v1/EQ";
const NASDAQ = "https://api.nasdaq.com/api/quote";
const FUNDINFO = "https://www.fundinfo.com/en/ES-priv";

/** Deutsche Börse (Xetra): barras diarias; la de hoy trae el último precio de la sesión. */
export function parseXetraHistory(json: string): Point[] {
  const d = JSON.parse(json) as { s?: string; t?: number[]; c?: number[] };
  if (d.s !== "ok" || !d.t?.length) return [];
  return d.t.map((t, i) => [isoOf(Math.floor(t / 86_400)), d.c?.[i] ?? 0] as Point).filter(([, v]) => v > 0);
}
export function parseXetraQuote(json: string): { currency: string; price: number | null } {
  const d = JSON.parse(json) as { currency?: { originalValue?: string }; closingPricePrevTradingDay?: number; lastPrice?: number };
  if (!d.currency?.originalValue) throw new Error("Deutsche Börse no cotiza este ISIN en Xetra");
  return { currency: d.currency.originalValue.toUpperCase(), price: d.lastPrice ?? d.closingPricePrevTradingDay ?? null };
}
export async function xetraPrices(get: Get, isin: string, from: string, today: string): Promise<Point[]> {
  const out = new Map<string, number>();
  // Cada respuesta trae como mucho un año de barras: un histórico largo se pide por tramos.
  for (let start = dayNum(from), n = 0; start <= dayNum(today) && n < 30; start += 300, n++) {
    const end = Math.min(start + 300, dayNum(today) + 1);
    const chunk = parseXetraHistory(await get(`${XETRA}/tradingview/history?symbol=XETR:${encodeURIComponent(isin)}&resolution=1D&from=${start * 86_400}&to=${end * 86_400}`));
    for (const [d, v] of chunk) out.set(d, v);
  }
  return [...out.entries()].sort((x, y) => x[0].localeCompare(y[0]));
}

/** BME (Bolsa de Madrid): hasta el cierre, la fila de hoy trae el último cruce en `last`. */
export function parseBmePrices(json: string): { points: Point[]; more: boolean } {
  const d = JSON.parse(json) as { hasMoreResults?: boolean; data?: Array<{ date?: string; close?: number; last?: number }> };
  const points = (d.data ?? [])
    .map((r) => [`${r.date?.slice(0, 4)}-${r.date?.slice(4, 6)}-${r.date?.slice(6, 8)}`, r.close && r.close > 0 ? r.close : (r.last ?? 0)] as Point)
    .filter(([date, v]) => isIsoDate(date) && v > 0)
    .sort((x, y) => x[0].localeCompare(y[0]));
  return { points, more: !!d.hasMoreResults };
}
export async function bmePrices(get: Get, isin: string, from: string, today: string): Promise<Point[]> {
  const out = new Map<string, number>();
  const compact = (iso: string) => iso.replace(/-/g, "");
  // El histórico solo hace falta si hay más de dos sesiones que recuperar.
  if (dayNum(today) - dayNum(from) > 9) {
    for (let page = 0; page < 60; page++) {
      const chunk = parseBmePrices(await get(`${BME}/HistoricalSharesPrices?isin=${encodeURIComponent(isin)}&from=${compact(from)}&to=${compact(today)}&pageSize=50&page=${page}`));
      for (const [d, v] of chunk.points) out.set(d, v);
      if (!chunk.more || !chunk.points.length) break;
    }
  }
  for (const [d, v] of parseBmePrices(await get(`${BME}/LastHistoricalSharesPrices?isin=${encodeURIComponent(isin)}`)).points) out.set(d, v);
  return [...out.entries()].sort((x, y) => x[0].localeCompare(y[0]));
}

/** Nasdaq (también valores del NYSE): «11/23/2026», «$279.53». */
export function parseNasdaqHistory(json: string): Point[] {
  const d = JSON.parse(json) as { data?: { tradesTable?: { rows?: Array<{ date?: string; close?: string }> } | null } | null };
  return (d.data?.tradesTable?.rows ?? [])
    .map((r) => {
      const [m, day, y] = (r.date ?? "").split("/");
      return [`${y}-${m}-${day}`, Number((r.close ?? "").replace(/[$,]/g, ""))] as Point;
    })
    .filter(([date, v]) => isIsoDate(date) && Number.isFinite(v) && v > 0)
    .sort((x, y) => x[0].localeCompare(y[0]));
}
export async function nasdaqPrices(get: Get, ticker: string, from: string, today: string): Promise<Point[]> {
  const url = (cls: string) => `${NASDAQ}/${encodeURIComponent(ticker.toUpperCase())}/historical?assetclass=${cls}&fromdate=${from}&todate=${today}&limit=9999`;
  const stocks = parseNasdaqHistory(await get(url("stocks")));
  // Los ETF estadounidenses van en otra clase.
  return stocks.length ? stocks : parseNasdaqHistory(await get(url("etf")));
}

/**
 * fundinfo: valores liquidativos diarios de un fondo por ISIN (unos tres años), los
 * del gráfico de su ficha, en la divisa que se pida. (Su buscador, que daba solo el
 * último valor, dejó de responder en diciembre de 2026.)
 */
export function parseFundinfoChart(body: string): Point[] {
  if (!body.trim()) return [];
  const d = JSON.parse(body) as unknown;
  if (!Array.isArray(d)) return [];
  return d
    .filter((r): r is [number, number] => Array.isArray(r) && Number.isFinite(r[0]) && Number(r[1]) > 0)
    .map(([t, v]) => [isoOf(Math.floor(t / 86_400_000)), Number(v)] as Point)
    .sort((x, y) => x[0].localeCompare(y[0]));
}
export async function fundinfoPrices(get: Get, isin: string, currency: string): Promise<Point[]> {
  const pts = parseFundinfoChart(await get(`${FUNDINFO}/Charts/StockChartData?isin=${encodeURIComponent(isin)}&currency=${encodeURIComponent(currency)}&dataType=OFDY901035`));
  if (!pts.length) throw new Error("fundinfo no tiene valor liquidativo para este ISIN");
  return pts;
}
/** Divisa de un fondo según su ficha en fundinfo: la de la clase y, si no está, la del fondo. */
export function parseFundinfoCurrency(json: string): string | null {
  const S = (JSON.parse(json) as { Data?: { S?: Record<string, string> } | null }).Data?.S ?? {};
  return (S.OFST020540 ?? S.OFST010410 ?? "").toUpperCase() || null;
}
/** Nombre de la clase, del título de su ficha («COBAS INTERNACIONAL CLASE D | fundinfo»). */
export function parseFundinfoTitle(html: string): string | null {
  const m = /<title>([^<|]+)\|\s*fundinfo/i.exec(html);
  return m?.[1]?.trim().replace(/&amp;/g, "&") || null;
}

/** Un salto así entre dos cierres seguidos no es mercado: hay que mirar si hubo split. */
export function splitSuspect(stored: Point[], incoming: Point[]): boolean {
  const first = incoming[0]?.[0];
  if (!first) return false;
  const before = [...stored].reverse().find(([d]) => d < first);
  const series = before ? [before, ...incoming] : incoming;
  return series.some(([, v], i) => i > 0 && (v / series[i - 1]![1] > 1.9 || v / series[i - 1]![1] < 0.52));
}

/** Pasa a unidades actuales los precios anteriores a un split. */
export const rescaleBefore = (points: Point[], date: string, ratio: number): Point[] => points.map(([d, v]) => (d < date ? [d, v / ratio] : [d, v]) as Point);

// ── Binance: criptomonedas, velas diarias públicas (sin clave) ──────────────

const BINANCE = "https://data-api.binance.vision/api/v3";

/** Cierre de cada vela diaria (UTC). La de hoy viene con el último precio. */
export function parseBinanceKlines(json: string): Point[] {
  const data = JSON.parse(json) as unknown;
  if (!Array.isArray(data)) throw new Error("Binance no devuelve precios para este par");
  return (data as Array<[number, string, string, string, string]>)
    .map((k) => [isoOf(Math.floor(k[0] / 86_400_000)), Number(k[4])] as Point)
    .filter(([, v]) => Number.isFinite(v) && v > 0);
}

export async function binancePrices(get: Get, pair: string, from: string, today: string): Promise<Point[]> {
  const out: Point[] = [];
  let start = dayNum(from);
  // Mil velas por petición: un histórico largo se pide por tramos.
  for (let page = 0; page < 8 && start <= dayNum(today); page++) {
    let chunk: Point[];
    try {
      chunk = parseBinanceKlines(await get(`${BINANCE}/klines?symbol=${encodeURIComponent(pair.toUpperCase())}&interval=1d&startTime=${start * 86_400_000}&limit=1000`));
    } catch (e) {
      throw new Error(message(e).includes("400") ? `Binance no tiene el par ${pair.toUpperCase()}` : message(e));
    }
    if (!chunk.length) break;
    out.push(...chunk);
    if (chunk.length < 1000) break;
    start = dayNum(chunk[chunk.length - 1]![0]) + 1;
  }
  return out;
}

/** Monedas en las que puede cotizar un par de Binance para valorarlo: las monedas estables en dólares cuentan como USD. */
const BINANCE_QUOTES: Array<[string, string]> = [
  ["FDUSD", "USD"], ["USDT", "USD"], ["USDC", "USD"], ["EUR", "EUR"], ["GBP", "GBP"], ["TRY", "TRY"], ["JPY", "JPY"], ["BRL", "BRL"], ["PLN", "PLN"], ["USD", "USD"],
];

/**
 * Divisa en la que cotiza un par: ETHEUR → EUR, ETHUSDT → USD. Un par contra otra
 * criptomoneda (ETHBTC) no se puede pasar a euros: se rechaza en vez de tomarlo por dólares.
 */
export const binanceCurrency = (pair: string): string => {
  const p = pair.toUpperCase();
  const hit = BINANCE_QUOTES.find(([q]) => p.endsWith(q) && p.length > q.length);
  if (!hit) throw new Error(`El par ${p} no cotiza en euros ni en dólares: usa uno como ${p.slice(0, 3)}EUR o ${p.slice(0, 3)}USDT`);
  return hit[1];
};

// ── Indexa Capital: valor del plan o de los fondos de la cartera (con clave) ─

const INDEXA = "https://api.indexacapital.com";
export type IndexaQuote = { identifier: string; name: string; price: number; date: string };

export function parseIndexaAccounts(json: string): string[] {
  const data = JSON.parse(json) as { accounts?: Array<{ account_number?: string; status?: string }> };
  return (data.accounts ?? []).filter((a) => a.status === "active" && a.account_number).map((a) => a.account_number!);
}

/** De la cartera solo interesan el precio y la fecha de cada instrumento. */
export function parseIndexaPortfolio(json: string): IndexaQuote[] {
  const data = JSON.parse(json) as {
    portfolio?: { date?: string };
    instrument_accounts?: Array<{ positions?: Array<{ price?: number; date?: string; instrument?: { identifier?: string; isin_code?: string; name?: string } }> }>;
  };
  const out: IndexaQuote[] = [];
  for (const ia of data.instrument_accounts ?? []) {
    for (const p of ia.positions ?? []) {
      const date = (p.date ?? data.portfolio?.date ?? "").slice(0, 10);
      const identifier = p.instrument?.identifier || p.instrument?.isin_code || "";
      if (identifier && typeof p.price === "number" && p.price > 0 && isIsoDate(date)) out.push({ identifier, name: p.instrument?.name ?? identifier, price: p.price, date });
    }
  }
  return out;
}

export async function indexaQuotes(get: Get): Promise<IndexaQuote[]> {
  let accounts: string[];
  try {
    accounts = parseIndexaAccounts(await get(`${INDEXA}/users/me`));
  } catch (e) {
    throw new Error(/40[13]/.test(message(e)) ? "Indexa rechaza la clave: genera una nueva en su web y ponla en Ajustes → Conexiones" : message(e));
  }
  const out: IndexaQuote[] = [];
  for (const n of accounts) out.push(...parseIndexaPortfolio(await get(`${INDEXA}/accounts/${encodeURIComponent(n)}/portfolio`)));
  return out;
}

/** La posición que corresponde a un activo: por identificador o, si solo hay una, esa. */
export function pickIndexa(quotes: IndexaQuote[], identifier: string | null): IndexaQuote {
  const hit = identifier ? quotes.find((q) => q.identifier === identifier) : quotes.length === 1 ? quotes[0] : undefined;
  if (hit) return hit;
  throw new Error(
    identifier
      ? `Indexa no tiene ninguna posición con el identificador ${identifier}`
      : quotes.length
        ? `Indexa tiene varias posiciones: indica cuál (${quotes.map((q) => q.identifier).join(", ")})`
        : "Indexa no tiene posiciones en tus cuentas activas",
  );
}

export async function indexaStatus(get: Get): Promise<string> {
  const n = parseIndexaAccounts(await get(`${INDEXA}/users/me`)).length;
  return n === 1 ? "Conectado · 1 cuenta activa" : `Conectado · ${n} cuentas activas`;
}

export type Probe = { price: number; date: string; currency: string; name: string | null; kind: AssetKind | null; /** Código en la fuente, si se ha averiguado. */ code?: string };
export type ProbeInput = { priceSource: Exclude<PriceSource, "manual">; symbol: string | null; isin: string | null; currency: string };

/**
 * Pregunta a la fuente por un activo antes de guardarlo: confirma que existe,
 * en qué divisa cotiza y cuál es su último precio.
 */
export async function probeSource(get: Get, src: ProbeInput): Promise<Probe> {
  const today = todayIso();
  const lastOf = (pts: Point[], who: string): Point => {
    const last = pts[pts.length - 1];
    if (!last) throw new Error(`${who} no tiene precios recientes de este activo`);
    return last;
  };
  switch (src.priceSource) {
    case "yahoo": {
      if (!src.symbol) throw new Error("Falta el símbolo");
      const q = await yahooChart(get, src.symbol, addDays(today, -10), today);
      const last = lastOf(q.points, "Yahoo");
      return { price: last[1], date: last[0], currency: q.currency, name: q.name, kind: q.kind };
    }
    case "xetra": {
      if (!src.isin) throw new Error("Falta el ISIN");
      const q = parseXetraQuote(await get(`${XETRA}/data/price_information/single?isin=${encodeURIComponent(src.isin)}&mic=XETR`));
      const last = lastOf(await xetraPrices(get, src.isin, addDays(today, -10), today), "Deutsche Börse");
      return { price: last[1], date: last[0], currency: q.currency, name: null, kind: null };
    }
    case "bme": {
      if (!src.isin) throw new Error("Falta el ISIN");
      const last = lastOf(await bmePrices(get, src.isin, addDays(today, -3), today), "BME");
      return { price: last[1], date: last[0], currency: "EUR", name: null, kind: "stock" };
    }
    case "nasdaq": {
      if (!src.symbol) throw new Error("Falta el ticker, por ejemplo GOOG");
      const last = lastOf(await nasdaqPrices(get, src.symbol, addDays(today, -10), today), "Nasdaq");
      return { price: last[1], date: last[0], currency: "USD", name: null, kind: null, code: src.symbol.toUpperCase() };
    }
    case "fundinfo": {
      if (!src.isin) throw new Error("Falta el ISIN");
      const isin = encodeURIComponent(src.isin);
      const currency = parseFundinfoCurrency(await get(`${FUNDINFO}/Fund/Data?OFST020000=${isin}`)) ?? src.currency;
      const last = lastOf(await fundinfoPrices(get, src.isin, currency), "fundinfo");
      const name = await get(`${FUNDINFO}/Fund/${isin}`).then(parseFundinfoTitle, () => null);
      return { price: last[1], date: last[0], currency, name, kind: "fund" };
    }
    case "binance": {
      if (!src.symbol) throw new Error("Falta el par, por ejemplo ETHEUR");
      const last = lastOf(await binancePrices(get, src.symbol, addDays(today, -3), today), "Binance");
      return { price: last[1], date: last[0], currency: binanceCurrency(src.symbol), name: null, kind: "crypto", code: src.symbol.toUpperCase() };
    }
    case "indexa": {
      const q = pickIndexa(await indexaQuotes(get), src.symbol);
      return { price: q.price, date: q.date, currency: "EUR", name: q.name, kind: "fund", code: q.identifier };
    }
    case "ft": {
      if (!src.isin) throw new Error("Falta el ISIN");
      const q = parseFtQuote(await get(`${FT}/data/funds/tearsheet/summary?s=${encodeURIComponent(`${src.isin}:${src.currency}`)}`));
      return { price: q.price, date: q.date ?? today, currency: q.currency, name: q.name, kind: "fund" };
    }
  }
}

export type SearchHit = { symbol: string; name: string; kind: AssetKind; exchange: string };

export function parseYahooSearch(json: string): SearchHit[] {
  const data = JSON.parse(json) as {
    quotes?: Array<{ symbol?: string; shortname?: string; longname?: string; quoteType?: string; exchDisp?: string }>;
  };
  return (data.quotes ?? [])
    .filter((x) => x.symbol && KIND[x.quoteType ?? ""])
    .map((x) => ({
      symbol: x.symbol!,
      name: x.longname ?? x.shortname ?? x.symbol!,
      kind: KIND[x.quoteType!]!,
      exchange: x.exchDisp ?? "",
    }));
}

/** Busca por nombre, símbolo o ISIN. */
export const searchMarket = async (get: Get, q: string): Promise<SearchHit[]> =>
  parseYahooSearch(
    await get(
      `https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0&listsCount=0`,
    ),
  );

/** Tipos de referencia del BCE (unidades de divisa por 1 EUR) a partir de su CSV. */
export function parseEcbCsv(csv: string): Map<string, Point[]> {
  const out = new Map<string, Point[]>();
  const lines = csv.split(/\r?\n/);
  const head = lines[0]?.split(",") ?? [];
  const iC = head.indexOf("CURRENCY");
  const iD = head.indexOf("TIME_PERIOD");
  const iV = head.indexOf("OBS_VALUE");
  if (iC < 0 || iD < 0 || iV < 0) return out;
  for (const line of lines.slice(1)) {
    // Las columnas que interesan van antes de cualquier campo entrecomillado.
    const c = line.split(",", Math.max(iC, iD, iV) + 1);
    const rate = Number(c[iV]);
    if (!c[iC] || !c[iD] || !(rate > 0)) continue;
    let arr = out.get(c[iC]!);
    if (!arr) out.set(c[iC]!, (arr = []));
    arr.push([c[iD]!, rate]);
  }
  return out;
}

export async function ecbRates(get: Get, currencies: string[], from: string): Promise<Map<string, Point[]>> {
  if (!currencies.length) return new Map();
  try {
    return parseEcbCsv(
      await get(
        `https://data-api.ecb.europa.eu/service/data/EXR/D.${currencies.join("+")}.EUR.SP00.A?startPeriod=${from}&format=csvdata`,
      ),
    );
  } catch (e) {
    // El BCE responde 404 cuando no publica ninguna de las divisas pedidas.
    if (message(e).includes("404")) return new Map();
    throw e;
  }
}

/**
 * Une los splits guardados con los de Yahoo. Los guardados mandan: uno de Yahoo
 * solo se añade si no hay ya otro a menos de 10 días (sería el mismo split con
 * la fecha desplazada, y aplicarlo dos veces multiplicaría las unidades).
 */
export function mergeSplits(saved: Point[], yahoo: Point[]): Point[] {
  const out = [...saved];
  for (const y of yahoo) {
    if (!out.some(([d]) => Math.abs(dayNum(d) - dayNum(y[0])) <= 10)) out.push(y);
  }
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

export type SyncIssue = { what: string; message: string };
export type SyncResult = { ops: Op[]; issues: SyncIssue[] };

const fresh = (meta: Meta, key: string, force: boolean, ms = FRESH_MS) =>
  !force && !!meta[key] && Date.now() - Date.parse(meta[key]!) < ms;

const span = (pts: Point[] | undefined) =>
  pts?.length ? { min: pts[0]![0], max: pts[pts.length - 1]![0] } : null;

/**
 * Calcula qué falta por descargar y lo descarga. No toca el estado: devuelve
 * los cambios para que el almacén los aplique y los guarde de una vez.
 */
/** Activos cuyo precio toca descargar: los de fuente automática sin precio o con la descarga caducada. */
/**
 * A qué activos se les pide precio. Con `held` (los que se tienen hoy), solo a
 * esos: lo que no se tiene está archivado y su histórico basta para el pasado.
 * La excepción es un activo con operaciones y sin ningún precio guardado (se
 * registró cuando ya estaba vendido): se baja una vez, para valorar bien su historia.
 */
function tracked(state: AppState, held?: ReadonlySet<string>): AppState["assets"] {
  if (!held) return state.assets;
  const traded = new Set<string>();
  for (const t of state.txs) {
    if (t.assetId) traded.add(t.assetId);
    if (t.toAssetId) traded.add(t.toAssetId);
  }
  return state.assets.filter((a) => held.has(a.id) || (traded.has(a.id) && !state.prices[a.id]?.length));
}

export function dueAssets(state: AppState, meta: Meta, force = false, held?: ReadonlySet<string>): AppState["assets"] {
  return tracked(state, held).filter((a) => {
    if (a.priceSource === "manual") return false;
    if (a.priceSource !== "indexa" && !(SOURCE_BY_ISIN[a.priceSource] ? a.isin : a.symbol)) return false;
    return !(state.prices[a.id]?.length && fresh(meta, `fetched:asset:${a.id}`, force));
  });
}

export type SyncProgress = { name: string; done: number; total: number };

export async function syncMarket(
  state: AppState,
  meta: Meta,
  get: Get,
  force = false,
  onProgress?: (p: SyncProgress) => void,
  /** Los activos que se tienen hoy; sin esto se actualizan todos. */
  held?: ReadonlySet<string>,
): Promise<SyncResult> {
  const ops: Op[] = [];
  const issues: SyncIssue[] = [];
  const today = todayIso();
  const stamp = () => new Date().toISOString();
  let got = false;
  // Avance para la pantalla de carga: cuántos activos han terminado y cuál se está pidiendo.
  const assets = tracked(state, held);
  const total = dueAssets(state, meta, force, held).length;
  let started = 0;
  let done = 0;
  let current = "";
  const report = () => onProgress?.({ name: current, done: Math.min(done, total), total: Math.max(total, started) });
  // Cada activo recuerda su último fallo para que se vea cuál no se está actualizando.
  const failed = (id: string, why: string) => ops.push({ op: "meta", key: `failed:asset:${id}`, value: JSON.stringify({ at: stamp(), message: why }) });
  const fetched = (id: string) => {
    got = true;
    ops.push({ op: "meta", key: `fetched:asset:${id}`, value: stamp() });
    if (meta[`failed:asset:${id}`]) ops.push({ op: "meta", key: `failed:asset:${id}`, value: "" });
  };
  const firstTx = state.txs.reduce((m, t) => (t.date < m ? t.date : m), today);
  const floor = addDays(today, -400);
  const globalStart = addDays(firstTx < floor ? firstTx : floor, -10);

  // ── Tipos de cambio (una sola petición por fecha de inicio) ──
  const currencies = new Set<string>();
  for (const a of state.accounts) currencies.add(a.currency);
  for (const a of state.assets) currencies.add(a.currency);
  for (const t of state.txs) currencies.add(t.currency);
  currencies.delete("EUR");
  const byStart = new Map<string, string[]>();
  for (const c of currencies) {
    const have = span(state.fx[c]);
    const covers = !!have && have.min <= addDays(globalStart, 7);
    if (covers && fresh(meta, `fetched:fx:${c}`, force)) continue;
    const from = covers ? addDays(have!.max, -7) : globalStart;
    byStart.set(from, [...(byStart.get(from) ?? []), c]);
  }
  for (const [from, list] of byStart) {
    try {
      const rates = await ecbRates(get, list, from);
      for (const c of list) {
        const pts = rates.get(c);
        if (pts?.length) ops.push({ op: "fx", currency: c, points: pts });
        else if (!state.fx[c]?.length) {
          issues.push({ what: c, message: "El BCE no publica esta divisa; se usa el cambio de tus operaciones." });
        }
        ops.push({ op: "meta", key: `fetched:fx:${c}`, value: stamp() });
        got = true;
      }
    } catch (e) {
      issues.push({ what: list.join(", "), message: `Tipos de cambio: ${message(e)}` });
    }
  }

  // ── Cotizaciones ──
  // Cada fuente tiene su cola: sus activos van uno tras otro (las webs bloquean las
  // ráfagas y el núcleo nativo deja además un hueco entre dos peticiones al mismo
  // servidor), pero las colas van a la vez: una fuente lenta no hace esperar a las
  // demás. (Aquí no se usan temporizadores: la interfaz los congela cuando la
  // ventana no está a la vista.)
  type A = AppState["assets"][number];
  const lane = async (list: A[], one: (a: A, begin: (name: string) => void) => Promise<void>) => {
    for (const a of list) {
      let began = false;
      try {
        await one(a, (name) => {
          began = true;
          started++;
          current = name;
          report();
        });
      } finally {
        if (began) {
          done++;
          report();
        }
      }
    }
  };
  const firstByAsset = new Map<string, string>();
  for (const t of state.txs) {
    for (const id of [t.assetId, t.toAssetId]) {
      if (id && (!firstByAsset.has(id) || t.date < firstByAsset.get(id)!)) firstByAsset.set(id, t.date);
    }
  }
  let limited = false;
  const yahooLane = lane(assets, async (a, begin) => {
    if (a.priceSource !== "yahoo" || !a.symbol) return;
    const first = firstByAsset.get(a.id) ?? today;
    const need = addDays(first < floor ? first : floor, -10);
    const have = span(state.prices[a.id]);
    // Cubierto si lo guardado llega a la fecha que hace falta, o si ya se pidió desde
    // ahí y Yahoo no tiene nada anterior (un valor que salió a bolsa después).
    const askedFrom = meta[`fullfrom:asset:${a.id}`];
    const covers = !!have && (have.min <= addDays(need, 10) || (!!askedFrom && askedFrom <= addDays(need, 10)));
    if (covers && fresh(meta, `fetched:asset:${a.id}`, force)) return;
    if (limited) {
      // Tras un bloqueo no se insiste, pero queda anotado qué se quedó sin actualizar.
      failed(a.id, YAHOO_LIMIT);
      return;
    }
    begin(a.name);
    try {
      let q = await yahooChart(get, a.symbol, covers ? addDays(have!.max, -7) : need, today);
      let full = !covers;
      if (covers && q.splits.length) {
        // Split nuevo: Yahoo reajusta todo el histórico, así que se baja entero otra vez.
        const known = state.splits[a.id] ?? [];
        if (mergeSplits(known, q.splits).length > known.length) {
          q = await yahooChart(get, a.symbol, need, today);
          full = true;
        }
      }
      if (q.currency && q.currency !== a.currency) throw new Error(`Yahoo lo cotiza en ${q.currency} y el activo está en ${a.currency}: revisa el símbolo o la divisa del activo`);
      // Nunca se sustituye lo guardado por algo vacío o más corto: se conserva y se avisa.
      const stored = state.prices[a.id] ?? [];
      const shorter = full && stored.length > 0 && (!q.points.length || q.points[0]![0] > addDays(stored[0]![0], 10));
      if (shorter) {
        issues.push({ what: a.name, message: "Yahoo ha devuelto menos histórico del que había guardado; se conserva el guardado." });
        if (q.points.length) ops.push({ op: "prices", assetId: a.id, points: q.points });
      } else {
        if (full) ops.push({ op: "splits", assetId: a.id, points: mergeSplits(state.splits[a.id] ?? [], q.splits) });
        ops.push({ op: "prices", assetId: a.id, points: q.points, replace: full });
        if (full) ops.push({ op: "meta", key: `fullfrom:asset:${a.id}`, value: need });
      }
      fetched(a.id);
    } catch (e) {
      const msg = message(e);
      if (msg.includes("429")) {
        issues.push({ what: "Yahoo Finance", message: `${YAHOO_LIMIT}. Se conservan los últimos precios guardados; vuelve a intentarlo en unos minutos.` });
        failed(a.id, YAHOO_LIMIT);
        limited = true;
        return;
      }
      issues.push({ what: a.name, message: msg });
      failed(a.id, msg);
    }
  });

  // ── Fondos por ISIN en Financial Times ──
  const ftLane = lane(assets, async (a, begin) => {
    if (a.priceSource !== "ft" || !a.isin) return;
    if (fresh(meta, `fetched:asset:${a.id}`, force)) return;
    const have = span(state.prices[a.id]);
    // Solo se pide histórico si falta más de una semana; lo normal es un valor liquidativo al día.
    const first = firstByAsset.get(a.id) ?? today;
    // Si lo guardado no llega a la primera operación, se vuelve a pedir desde ahí (una vez al día).
    const short = !!have && have.min > addDays(first, 3) && !fresh(meta, `backfill:asset:${a.id}`, false, 86_400_000);
    const gapFrom = !have || short ? addDays(first, -10) : have.max < addDays(today, -7) ? have.max : null;
    if (short) ops.push({ op: "meta", key: `backfill:asset:${a.id}`, value: stamp() });
    begin(a.name);
    try {
      ops.push({ op: "prices", assetId: a.id, points: await ftPrices(get, a.isin, a.currency, gapFrom, today) });
      fetched(a.id);
    } catch (e) {
      issues.push({ what: a.name, message: message(e) });
      failed(a.id, message(e));
    }
  });

  // ── Bolsas y fundinfo: fuente principal y, si falla, respaldo ──
  // Si la fuente está caída (no contesta, o contesta con error a cualquier cosa), en
  // esta actualización ya no se le pregunta por el resto de sus activos: van directos
  // al respaldo, con el mismo motivo.
  const sourceDown = (msg: string) => /^(HTTP (?!404)\d{3}|Sin conexión|Sin respuesta)/.test(msg);
  const exchangeLane = (src: "xetra" | "bme" | "nasdaq" | "fundinfo") => {
    let down: string | null = null;
    return lane(assets.filter((a) => a.priceSource === src), async (a, begin) => {
      const id = src === "nasdaq" ? a.symbol : a.isin;
      if (!id) return;
      const stored = state.prices[a.id] ?? [];
      const have = span(stored);
      if (have && fresh(meta, `fetched:asset:${a.id}`, force)) return;
      const first = firstByAsset.get(a.id) ?? today;
      const from = have ? addDays(have.max, -7) : addDays(first < floor ? first : floor, -10);
      let pts: Point[] = [];
      let via: string | null = null;
      let why = "";
      begin(a.name);
      // Cada bolsa cotiza en su divisa: un activo en otra se valoraría mal sin que se notara.
      const fixed = src === "xetra" || src === "bme" ? "EUR" : src === "nasdaq" ? "USD" : null;
      if (fixed && a.currency !== fixed) {
        const why = `${PRIMARY_NAME[src]} cotiza en ${fixed} y el activo está en ${a.currency}: corrige la divisa del activo o su fuente`;
        issues.push({ what: a.name, message: why });
        failed(a.id, why);
        return;
      }
      try {
        if (down) throw new Error(down);
        if (src === "xetra") pts = await xetraPrices(get, id, from, today);
        else if (src === "bme") pts = await bmePrices(get, id, from, today);
        else if (src === "nasdaq") pts = await nasdaqPrices(get, id, from, today);
        else {
          const all = await fundinfoPrices(get, id, a.currency);
          // Si lo guardado no llega a la primera operación, se toma también lo anterior.
          const short = !have || have.min > addDays(first, 3);
          pts = all.filter(([d]) => d >= (short ? addDays(first < floor ? first : floor, -10) : from));
          // fundinfo da unos tres años: lo que falte de antes se pide a FT, como mucho una vez al día.
          const oldest = pts[0]?.[0] ?? today;
          if (short && oldest > addDays(first, 3) && !fresh(meta, `backfill:asset:${a.id}`, false, 86_400_000)) {
            ops.push({ op: "meta", key: `backfill:asset:${a.id}`, value: stamp() });
            try {
              pts = [...(await ftPrices(get, id, a.currency, addDays(first, -10), oldest)).filter(([d]) => d < oldest), ...pts];
            } catch {
              // Mañana se vuelve a probar.
            }
          }
        }
        if (!pts.length) throw new Error("no devuelve precios");
      } catch (e) {
        if (!down && sourceDown(message(e))) down = message(e);
        why = `${PRIMARY_NAME[src]}: ${message(e)}`;
        pts = [];
        try {
          if (src === "fundinfo") {
            pts = await ftPrices(get, id, a.currency, have ? null : from, today);
            via = "Financial Times";
          } else if (a.symbol && !limited) {
            const q = await yahooChart(get, a.symbol, from, today);
            if (q.currency && q.currency !== a.currency) throw new Error(`el respaldo (${a.symbol}) cotiza en ${q.currency}, no en ${a.currency}`);
            pts = q.points;
            via = "Yahoo Finance";
          }
        } catch (e2) {
          if (message(e2).includes("429")) limited = true;
          why += ` · respaldo: ${message(e2)}`;
        }
      }
      if (!pts.length) {
        issues.push({ what: a.name, message: why });
        failed(a.id, why);
        return;
      }
      // La fuente responde, pero con retraso: ya hay sesiones cerradas después de su
      // último precio (Nasdaq tardó días en publicar los cierres tras Acción de Gracias).
      // Se pregunta también al respaldo y de él se toma solo lo posterior. Si el respaldo
      // no responde o no tiene nada más nuevo, se sigue con lo de la fuente, sin aviso.
      const last = pts[pts.length - 1]![0];
      if (!via && sourceBehind(a, last, today)) {
        try {
          let newer: Point[] = [];
          let backup = "";
          if (src === "fundinfo") {
            newer = await ftPrices(get, id, a.currency, null, today);
            backup = "Financial Times";
          } else if (a.symbol && !limited) {
            const q = await yahooChart(get, a.symbol, last, today);
            if (!q.currency || q.currency === a.currency) newer = q.points;
            backup = "Yahoo Finance";
          }
          newer = newer.filter(([d]) => d > last && d <= today);
          if (newer.length) {
            pts = [...pts, ...newer];
            via = backup;
            why = `${PRIMARY_NAME[src]}: va con retraso, su último precio es del ${+last.slice(8, 10)}/${+last.slice(5, 7)}`;
          }
        } catch (e) {
          if (message(e).includes("429")) limited = true;
        }
      }
      // Las bolsas dan el histórico ya ajustado por los splits (en unidades de hoy).
      // Por eso: (1) en la primera descarga no se ve ningún salto, y los splits hay que
      // pedirlos aparte para ajustar las unidades de las operaciones antiguas; y (2) si
      // una actualización cruza un split, solo lo que ya estaba guardado está en las
      // unidades de antes: lo recién descargado ya viene ajustado y no se toca.
      if (a.kind !== "fund") {
        const known = state.splits[a.id] ?? [];
        if (!have) {
          if (a.symbol && !limited) {
            try {
              const all = mergeSplits(known, (await yahooChart(get, a.symbol, addDays(first < floor ? first : floor, -10), today)).splits);
              if (all.length > known.length) ops.push({ op: "splits", assetId: a.id, points: all });
            } catch (e) {
              if (message(e).includes("429")) limited = true;
              issues.push({ what: a.name, message: "No se han podido comprobar sus splits. Si ha tenido alguno desde tu primera compra, las unidades no cuadrarán." });
            }
          } else if (!a.symbol) {
            issues.push({ what: a.name, message: "Sin símbolo de Yahoo no se pueden comprobar sus splits. Añádelo en el activo si ha tenido alguno desde tu primera compra." });
          }
        } else if (splitSuspect(stored, pts)) {
          try {
            if (!a.symbol || limited) throw new Error("sin símbolo");
            const all = mergeSplits(known, (await yahooChart(get, a.symbol, from, today)).splits);
            const added = all.filter((sp) => !known.some((k) => k[0] === sp[0]));
            if (!added.length) throw new Error("sin split");
            const firstNew = pts[0]![0];
            let old = stored.filter(([d]) => d < firstNew);
            for (const [date, ratio] of added) old = rescaleBefore(old, date, ratio);
            ops.push({ op: "splits", assetId: a.id, points: all });
            ops.push({ op: "prices", assetId: a.id, points: [...old, ...pts], replace: true });
            pts = [];
          } catch {
            issues.push({ what: a.name, message: "El precio ha dado un salto que parece un split y no se ha podido confirmar. Revisa el activo." });
          }
        }
      }
      if (pts.length) ops.push({ op: "prices", assetId: a.id, points: pts });
      fetched(a.id);
      // Queda anotado si el precio vino del respaldo, para que se vea en Activos.
      const note = via ? JSON.stringify({ at: stamp(), source: via, message: why }) : "";
      if (note || meta[`backup:asset:${a.id}`]) ops.push({ op: "meta", key: `backup:asset:${a.id}`, value: note });
      if (via) issues.push({ what: a.name, message: `${why}. Se ha usado el respaldo (${via}).` });
    });
  };

  // ── Binance: criptomonedas ──
  const binanceLane = lane(assets, async (a, begin) => {
    if (a.priceSource !== "binance" || !a.symbol) return;
    const have = span(state.prices[a.id]);
    if (have && fresh(meta, `fetched:asset:${a.id}`, force)) return;
    begin(a.name);
    try {
      ops.push({ op: "prices", assetId: a.id, points: await binancePrices(get, a.symbol, have ? addDays(have.max, -3) : addDays(firstByAsset.get(a.id) ?? floor, -10), today) });
      fetched(a.id);
    } catch (e) {
      issues.push({ what: a.name, message: message(e) });
      failed(a.id, message(e));
    }
  });

  // ── Indexa Capital: una consulta sirve para todos sus activos ──
  const indexa = assets.filter((a) => a.priceSource === "indexa" && !(state.prices[a.id]?.length && fresh(meta, `fetched:asset:${a.id}`, force)));
  const indexaLane = (async () => {
    if (!indexa.length) return;
    let quotes: IndexaQuote[];
    try {
      quotes = await indexaQuotes(get);
    } catch (e) {
      issues.push({ what: "Indexa Capital", message: message(e) });
      for (const a of indexa) failed(a.id, message(e));
      return;
    }
    await lane(indexa, async (a, begin) => {
      begin(a.name);
      try {
        const q = pickIndexa(quotes, a.symbol);
        ops.push({ op: "prices", assetId: a.id, points: [[q.date, q.price]] });
        fetched(a.id);
      } catch (e) {
        issues.push({ what: a.name, message: message(e) });
        failed(a.id, message(e));
      }
    });
  })();

  await Promise.all([yahooLane, ftLane, exchangeLane("xetra"), exchangeLane("bme"), exchangeLane("nasdaq"), exchangeLane("fundinfo"), binanceLane, indexaLane]);

  // Solo cuenta como actualización si de verdad se descargó algo.
  if (got) ops.push({ op: "meta", key: "lastSync", value: stamp() });
  return { ops, issues };
}

/**
 * Tipo del BCE para una divisa en una fecha: el último publicado en o antes de
 * ese día. Si no está guardado lo descarga y devuelve también el cambio a aplicar.
 */
export async function fxOn(
  state: AppState,
  get: Get | null,
  currency: string,
  date: string,
): Promise<{ rate: number; date: string; ops: Op[] } | null> {
  if (currency === "EUR") return { rate: 1, date, ops: [] };
  const lookup = (pts: Point[] | undefined) => {
    let hit: Point | null = null;
    for (const p of pts ?? []) {
      if (p[0] > date) break;
      hit = p;
    }
    return hit;
  };
  const have = span(state.fx[currency]);
  const covered = !!have && have.min <= date && (have.max >= date || have.max >= addDays(todayIso(), -4));
  if (covered || !get) {
    const hit = lookup(state.fx[currency]);
    return hit ? { rate: hit[1], date: hit[0], ops: [] } : null;
  }
  try {
    const pts = (await ecbRates(get, [currency], addDays(have && have.min <= date ? have.max : date, -10))).get(currency) ?? [];
    const hit = lookup([...(state.fx[currency] ?? []), ...pts].sort((a, b) => a[0].localeCompare(b[0])));
    return hit ? { rate: hit[1], date: hit[0], ops: pts.length ? [{ op: "fx", currency, points: pts }] : [] } : null;
  } catch {
    const hit = lookup(state.fx[currency]);
    return hit ? { rate: hit[1], date: hit[0], ops: [] } : null;
  }
}
