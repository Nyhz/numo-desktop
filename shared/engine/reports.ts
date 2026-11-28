import { addMonths, dayNum, isoOf } from "../dates.ts";
import type { Account, AppState, Asset, TxType } from "../types.ts";
import { holdingsAt, r2, rebuyWindowMonths, type Ledger } from "./ledger.ts";
import type { Scope, Timeline } from "./timeline.ts";

/** País según el prefijo del ISIN (XS y similares no identifican un país). */
export const countryOfIsin = (isin: string | null | undefined): string => {
  if (!isin || isin.length < 2) return "";
  const cc = isin.slice(0, 2).toUpperCase();
  return /^[A-Z]{2}$/.test(cc) && cc !== "XS" ? cc : "";
};

/** País donde se retienen los dividendos de un activo: el que tenga puesto o, si no, el del ISIN. */
export const taxCountryOf = (asset: { isin?: string | null; taxCountry?: string | null } | null | undefined): string => asset?.taxCountry || countryOfIsin(asset?.isin);

/** Retención a cuenta del IRPF sobre dividendos e intereses pagados en España. */
export const RETENCION_ES = 0.19;

/**
 * Bruto y retención a partir de lo que llega a la cuenta. El banco calcula la
 * retención sobre el bruto y la redondea al céntimo; aquí se busca el bruto
 * que, retenido así, deja exactamente ese neto.
 */
export const grossFromNet = (net: number, rate = RETENCION_ES): { gross: number; tax: number } => {
  if (!(net > 0) || !(rate > 0)) return { gross: r2(net), tax: 0 };
  const guess = r2(net / (1 - rate));
  for (const g of [guess, r2(guess - 0.01), r2(guess + 0.01)]) {
    const tax = r2(g * rate);
    if (r2(g - tax) === r2(net)) return { gross: g, tax };
  }
  return { gross: guess, tax: r2(guess - net) };
};

/** Una venta emparejada con el lote de compra que consume. */
export type GainRow = {
  sellTxId: string;
  asset: Asset;
  account: Account;
  qty: number;
  acqDate: string | null;
  acqValueEur: number;
  sellDate: string;
  saleValueEur: number;
  gainEur: number;
  /** Pérdida con recompra cercana: conviene revisar si es compensable. */
  review: boolean;
};

export type IncomeRow = {
  txId: string;
  date: string;
  type: Extract<TxType, "dividend" | "interest">;
  account: Account;
  asset: Asset | null;
  country: string;
  currency: string;
  grossNative: number;
  fxRate: number;
  grossEur: number;
  taxSourceEur: number;
  taxHomeEur: number;
  feeEur: number;
  netEur: number;
};

export type HoldingRow = {
  account: Account;
  asset: Asset;
  country: string;
  qty: number;
  price: number | null;
  currency: string;
  fxRate: number;
  valueEur: number;
};

export type CashRow = {
  account: Account;
  balance: number;
  balanceEur: number;
  /** Saldo medio del cuarto trimestre, en EUR. */
  avgQ4Eur: number;
};

export type YearReport = {
  year: number;
  /** Fecha de la foto de posiciones: 31 de diciembre, u hoy si el año no ha terminado. */
  asOf: string;
  gains: GainRow[];
  income: IncomeRow[];
  holdings: HoldingRow[];
  cash: CashRow[];
  totals: {
    gainsEur: number;
    lossesEur: number;
    netGainEur: number;
    saleValueEur: number;
    acqValueEur: number;
    dividendsGrossEur: number;
    interestGrossEur: number;
    taxSourceEur: number;
    taxHomeEur: number;
    incomeNetEur: number;
    /** Gastos aparte (custodia, mantenimiento): las operaciones de tipo comisión. */
    feesEur: number;
    /** Comisiones de compraventa: ya van dentro de los valores de adquisición y transmisión. */
    tradeFeesEur: number;
    holdingsEur: number;
    cashEur: number;
  };
};

/**
 * Parte del saldo positivo de dividendos e intereses con la que se pueden
 * compensar pérdidas de ventas en la base del ahorro (25 % desde 2018).
 */
const crossLimit = (year: number): number => (year >= 2018 ? 0.25 : year === 2017 ? 0.2 : year === 2016 ? 0.15 : year === 2015 ? 0.1 : 0);
/** Ejercicios siguientes en los que se puede compensar una pérdida. */
const CARRY_YEARS = 4;

export type TaxYearBase = { year: number; netGainEur: number; incomeEur: number };
export type LossYear = {
  year: number;
  /** Saldo de ganancias y pérdidas de las ventas del año. */
  netGainEur: number;
  /** Pérdidas de años anteriores que seguían pendientes al empezar el año. */
  pendingInEur: number;
  /** De ellas, las que se compensan este año: con ganancias y, hasta el límite, con dividendos e intereses. */
  usedEur: number;
  /** Pérdida de este año que se compensa con los dividendos e intereses del propio año. */
  offsetByIncomeEur: number;
  /** Pérdidas antiguas que caducan sin compensar al acabar este año. */
  expiredEur: number;
  /** Lo que queda pendiente para los años siguientes, por año de origen. */
  pendingOut: Array<{ year: number; lossEur: number; until: number }>;
};

/** Saldo de ventas y rendimientos brutos de cada año con actividad, del más antiguo al más reciente. */
export function taxYearBases(ledger: Ledger, scope: Scope): TaxYearBase[] {
  const ok = (id: string) => !scope || scope.has(id);
  const by = new Map<number, TaxYearBase>();
  const at = (date: string) => {
    const year = +date.slice(0, 4);
    let row = by.get(year);
    if (!row) by.set(year, (row = { year, netGainEur: 0, incomeEur: 0 }));
    return row;
  };
  for (const m of ledger.matches) if (ok(m.accountId)) at(m.sellDate).netGainEur += m.gainEur;
  for (const t of ledger.ntxs) if (ok(t.tx.accountId) && (t.tx.type === "dividend" || t.tx.type === "interest")) at(t.tx.date).incomeEur += t.grossEur;
  return [...by.values()].sort((a, b) => a.year - b.year);
}

/**
 * Arrastre de pérdidas patrimoniales entre ejercicios, orientativo: la pérdida
 * de un año se compensa primero con dividendos e intereses de ese año (hasta el
 * límite), y el resto con las ganancias (y el límite sobrante) de los cuatro
 * años siguientes, empezando por la más antigua.
 */
export function lossCarryover(bases: TaxYearBase[]): LossYear[] {
  const out: LossYear[] = [];
  let pending: Array<{ year: number; lossEur: number }> = [];
  if (!bases.length) return out;
  const byYear = new Map(bases.map((b) => [b.year, b]));
  for (let year = bases[0]!.year; year <= bases[bases.length - 1]!.year; year++) {
    const base = byYear.get(year) ?? { year, netGainEur: 0, incomeEur: 0 };
    const netGain = r2(base.netGainEur);
    const pendingIn = pending.reduce((s, p) => s + p.lossEur, 0);
    let cap = crossLimit(year) * Math.max(0, base.incomeEur);
    let used = 0;
    const consume = (room: number) => {
      for (const p of pending) {
        const take = Math.min(p.lossEur, room);
        p.lossEur = r2(p.lossEur - take);
        room -= take;
        used += take;
      }
    };
    let offsetByIncome = 0;
    let fresh = 0;
    if (netGain > 0) consume(netGain);
    else if (netGain < 0) {
      offsetByIncome = Math.min(-netGain, cap);
      cap -= offsetByIncome;
      fresh = r2(-netGain - offsetByIncome);
    }
    consume(cap);
    const expired = pending.filter((p) => p.year <= year - CARRY_YEARS).reduce((s, p) => s + p.lossEur, 0);
    pending = pending.filter((p) => p.year > year - CARRY_YEARS && p.lossEur >= 0.005);
    if (fresh >= 0.005) pending.push({ year, lossEur: fresh });
    out.push({
      year,
      netGainEur: netGain,
      pendingInEur: r2(pendingIn),
      usedEur: r2(used),
      offsetByIncomeEur: r2(offsetByIncome),
      expiredEur: r2(expired),
      pendingOut: pending.map((p) => ({ ...p, until: p.year + CARRY_YEARS })),
    });
  }
  return out;
}

/** Años con alguna operación, del más reciente al más antiguo. */
export function yearsWithActivity(state: AppState, today: string): number[] {
  const ys = new Set<number>([+today.slice(0, 4)]);
  for (const t of state.txs) ys.add(+t.date.slice(0, 4));
  return [...ys].sort((a, b) => b - a);
}

export function buildYearReport(
  ledger: Ledger,
  state: AppState,
  timeline: Timeline,
  scope: Scope,
  year: number,
  today: string,
): YearReport {
  const ok = (id: string) => !scope || scope.has(id);
  const accounts = new Map(state.accounts.map((a) => [a.id, a]));
  const assets = new Map(state.assets.map((a) => [a.id, a]));
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const asOf = to < today ? to : today;
  const asOfDay = dayNum(asOf);
  const { market } = ledger;

  // Compras por activo, para detectar recompras posteriores a una venta con pérdidas.
  // Un traspaso que entra en un fondo también es adquirirlo (cuenta su día, no la
  // fecha heredada de lo traspasado).
  const buysByAsset = new Map<string, number[]>();
  const bought = (assetId: string, day: number) => {
    const arr = buysByAsset.get(assetId) ?? [];
    arr.push(day);
    buysByAsset.set(assetId, arr);
  };
  for (const t of ledger.ntxs) {
    if (t.tx.type === "buy" && t.tx.assetId) bought(t.tx.assetId, t.day);
    if (t.tx.type === "transfer" && t.tx.toAssetId && t.tx.toAssetId !== t.tx.assetId) bought(t.tx.toAssetId, t.day);
  }

  const gains: GainRow[] = [];
  for (const m of ledger.matches) {
    if (!ok(m.accountId) || m.sellDate < from || m.sellDate > to) continue;
    const asset = assets.get(m.assetId);
    const account = accounts.get(m.accountId);
    if (!asset || !account) continue;
    let review = false;
    if (m.gainEur < 0) {
      const months = rebuyWindowMonths(asset.kind);
      if (months) {
        const sellDay = dayNum(m.sellDate);
        const until = dayNum(addMonths(m.sellDate, months));
        const boughtAfter = (buysByAsset.get(m.assetId) ?? []).some(
          (d) => d > sellDay && d <= until,
        );
        review = m.heldRecent || boughtAfter;
      }
    }
    gains.push({
      sellTxId: m.sellTxId,
      asset,
      account,
      qty: m.qty,
      acqDate: m.acqDate,
      acqValueEur: m.costEur,
      sellDate: m.sellDate,
      saleValueEur: m.proceedsEur,
      gainEur: m.gainEur,
      review,
    });
  }
  gains.sort(
    (a, b) =>
      a.sellDate.localeCompare(b.sellDate) ||
      a.asset.name.localeCompare(b.asset.name) ||
      (a.acqDate ?? "").localeCompare(b.acqDate ?? ""),
  );

  const income: IncomeRow[] = [];
  let feesEur = 0;
  let tradeFeesEur = 0;
  for (const t of ledger.ntxs) {
    const { tx } = t;
    if (!ok(tx.accountId) || tx.date < from || tx.date > to) continue;
    // Las de compraventa no se suman a los gastos: ya restan en la ganancia de cada venta
    // (valor de adquisición y de transmisión). Contarlas aparte sería deducirlas dos veces.
    if (tx.type === "fee") feesEur += t.grossEur;
    else if (tx.type === "buy" || tx.type === "sell") tradeFeesEur += t.feeEur;
    else feesEur += t.feeEur;
    if (tx.type !== "dividend" && tx.type !== "interest") continue;
    income.push({
      txId: tx.id,
      date: tx.date,
      type: tx.type,
      account: t.account,
      asset: t.asset,
      country: taxCountryOf(t.asset),
      currency: tx.currency,
      grossNative: tx.amount ?? 0,
      fxRate: tx.currency === "EUR" ? 1 : tx.fxRate,
      grossEur: t.grossEur,
      taxSourceEur: t.taxSourceEur,
      taxHomeEur: t.taxHomeEur,
      feeEur: t.feeEur,
      netEur: t.cashEur,
    });
  }

  const holdings: HoldingRow[] = [];
  for (const [key, qty] of holdingsAt(ledger, asOfDay)) {
    const [accountId, assetId] = key.split("|") as [string, string];
    if (!ok(accountId)) continue;
    const account = accounts.get(accountId);
    const asset = assets.get(assetId);
    if (!account || !asset) continue;
    const price = market.price(assetId, asOfDay);
    const fxRate = market.fx(asset.currency, asOfDay);
    holdings.push({
      account,
      asset,
      country: taxCountryOf(asset),
      qty,
      price,
      currency: asset.currency,
      fxRate,
      valueEur: r2((qty * (price ?? 0)) / fxRate),
    });
  }
  holdings.sort(
    (a, b) => a.account.name.localeCompare(b.account.name) || b.valueEur - a.valueEur,
  );

  const cash: CashRow[] = [];
  const iAsOf = asOfDay - timeline.start;
  const iQ4 = dayNum(`${year}-10-01`) - timeline.start;
  for (const [accountId, series] of timeline.cash) {
    const account = accounts.get(accountId);
    if (!account || !ok(accountId) || iAsOf < 0 || iAsOf >= timeline.n) continue;
    const balance = series[iAsOf]!;
    const fxAt = (i: number) => market.fx(account.currency, timeline.start + i);
    // El saldo medio se calcula en la divisa de la cuenta y se pasa a euros con el
    // cambio del último día (31 de diciembre), como el saldo a esa fecha.
    let sum = 0;
    let days = 0;
    for (let i = Math.max(iQ4, 0); i <= iAsOf; i++) {
      sum += series[i]!;
      days++;
    }
    sum /= fxAt(iAsOf);
    // Días del trimestre anteriores a la apertura de la cuenta cuentan como saldo cero.
    const q4Days = Math.max(asOfDay - dayNum(`${year}-10-01`) + 1, days, 1);
    if (Math.abs(balance) < 0.005 && sum === 0) continue;
    cash.push({
      account,
      balance: r2(balance),
      balanceEur: r2(balance / fxAt(iAsOf)),
      avgQ4Eur: iAsOf >= iQ4 ? r2(sum / q4Days) : 0,
    });
  }
  cash.sort((a, b) => a.account.name.localeCompare(b.account.name));

  const sum = <T>(rows: T[], f: (r: T) => number) => r2(rows.reduce((s, r) => s + f(r), 0));
  const div = income.filter((r) => r.type === "dividend");
  const int = income.filter((r) => r.type === "interest");
  return {
    year,
    asOf: isoOf(asOfDay),
    gains,
    income,
    holdings,
    cash,
    totals: {
      gainsEur: sum(gains, (g) => Math.max(g.gainEur, 0)),
      lossesEur: sum(gains, (g) => Math.min(g.gainEur, 0)),
      netGainEur: sum(gains, (g) => g.gainEur),
      saleValueEur: sum(gains, (g) => g.saleValueEur),
      acqValueEur: sum(gains, (g) => g.acqValueEur),
      dividendsGrossEur: sum(div, (r) => r.grossEur),
      interestGrossEur: sum(int, (r) => r.grossEur),
      taxSourceEur: sum(income, (r) => r.taxSourceEur),
      taxHomeEur: sum(income, (r) => r.taxHomeEur),
      incomeNetEur: sum(income, (r) => r.netEur),
      feesEur: r2(feesEur),
      tradeFeesEur: r2(tradeFeesEur),
      holdingsEur: sum(holdings, (h) => h.valueEur),
      cashEur: sum(cash, (c) => c.balanceEur),
    },
  };
}
