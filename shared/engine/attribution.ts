import { holdsCash, type AppState, type Asset } from "../types.ts";
import { r2, type Ledger } from "./ledger.ts";
import type { Scope, Timeline } from "./timeline.ts";

// De dónde viene la ganancia de un periodo. La misma cifra que da `periodStats`
// (variación de valor menos lo aportado), repartida en cuatro causas:
//
//   precio      lo que han subido o bajado los activos en su propia divisa
//   divisa      lo que ha movido el cambio frente al euro
//   cobrado     dividendos e intereses, ya sin retenciones
//   comisiones  las de compraventa, traspaso y custodia
//
// La divisa de un día es el valor con que se cerró el día anterior, en la divisa
// del activo, por lo que ha variado el cambio; el precio es todo lo demás. Así un
// activo que cotiza en euros nunca tiene efecto divisa, aunque invierta fuera: lo
// que haga el dólar dentro de un fondo en euros llega ya como precio.

export type AttributionRow = {
  /** null: lo que no es de ningún activo (intereses, comisiones sueltas, efectivo en otra divisa). */
  asset: Asset | null;
  priceEur: number;
  fxEur: number;
  /** Dividendos e intereses netos de retenciones. */
  incomeEur: number;
  /** Negativo: lo que restan. */
  feesEur: number;
  totalEur: number;
};

export type Attribution = Omit<AttributionRow, "asset"> & {
  /** Una fila por activo que ha sumado o restado algo, de la que más aporta a la que más quita. */
  rows: AttributionRow[];
};

type Acc = { price: number; fx: number; income: number; fees: number };
type Held = { qty: number; value: number; bought: number; sold: number };

const EPS = 0.005;
/** Cambia el signo sin dejar un «−0». */
const neg = (v: number) => r2(-v) || 0;

/**
 * Reparte la ganancia de los días (from, to] de la serie. `from` = -1 incluye el
 * primer día. Recorre las operaciones igual que `buildTimeline`, con las mismas
 * cuentas elegidas, y por eso la suma coincide con la ganancia del periodo.
 */
export function attribution(ledger: Ledger, state: AppState, scope: Scope, tl: Timeline, from: number, to: number): Attribution {
  const empty: Attribution = { rows: [], priceEur: 0, fxEur: 0, incomeEur: 0, feesEur: 0, totalEur: 0 };
  if (tl.n === 0 || to < 0 || to <= from) return empty;
  const { market } = ledger;
  const { start } = tl;
  const n = Math.min(to, tl.n - 1) + 1;
  const inScope = (id: string | null) => !!id && (!scope || scope.has(id));
  const assets = new Map(state.assets.map((a) => [a.id, a]));
  const accounts = new Map(state.accounts.map((a) => [a.id, a]));

  const pxCache = new Map<string, Float64Array>();
  const px = (assetId: string) => {
    let v = pxCache.get(assetId);
    if (!v) pxCache.set(assetId, (v = market.priceEurDaily(assetId, start, n)));
    return v;
  };
  const fxCache = new Map<string, Float64Array>();
  const fxOf = (ccy: string) => {
    let v = fxCache.get(ccy);
    if (!v) fxCache.set(ccy, (v = market.fxDaily(ccy, start, n)));
    return v;
  };

  const held = new Map<string, Held>();
  const heldOf = (assetId: string) => {
    let h = held.get(assetId);
    if (!h) held.set(assetId, (h = { qty: 0, value: 0, bought: 0, sold: 0 }));
    return h;
  };
  /** Clave "" = lo que no es de ningún activo. */
  const acc = new Map<string, Acc>();
  const accOf = (key: string) => {
    let a = acc.get(key);
    if (!a) acc.set(key, (a = { price: 0, fx: 0, income: 0, fees: 0 }));
    return a;
  };
  const cash = new Map<string, number>();

  const txs = ledger.ntxs;
  let p = 0;
  while (p < txs.length && txs[p]!.day < start) p++;

  for (let i = 0; i < n; i++) {
    const day = start + i;
    const live = i > from;

    // El efectivo en otra divisa también se mueve con el cambio (antes de las operaciones del día).
    if (live && i > 0) {
      for (const [acct, bal] of cash) {
        const ccy = accounts.get(acct)?.currency ?? "EUR";
        if (ccy === "EUR" || bal === 0) continue;
        const f = fxOf(ccy);
        accOf("").fx += (bal / f[i - 1]!) * (f[i - 1]! / f[i]! - 1);
      }
    }

    while (p < txs.length && txs[p]!.day <= day) {
      const t = txs[p++]!;
      const { tx } = t;
      const A = tx.accountId;
      const inA = inScope(A);
      const tracks = holdsCash(t.account.kind);
      const key = tx.assetId ?? "";
      switch (tx.type) {
        case "buy":
          if (inA && tx.assetId) {
            const h = heldOf(tx.assetId);
            h.qty += t.qty;
            h.bought += t.grossEur;
            if (tracks) cash.set(A, (cash.get(A) ?? 0) + t.cashAcct);
            if (live) accOf(key).fees += t.feeEur;
          }
          break;
        case "sell":
          if (inA && tx.assetId) {
            const h = heldOf(tx.assetId);
            h.qty -= t.qty;
            h.sold += t.grossEur;
            if (tracks) cash.set(A, (cash.get(A) ?? 0) + t.cashAcct);
            if (live) accOf(key).fees += t.feeEur;
          }
          break;
        case "dividend":
        case "interest":
          if (inA) {
            if (tracks) cash.set(A, (cash.get(A) ?? 0) + t.cashAcct);
            if (live) {
              accOf(key).income += t.cashEur + t.feeEur;
              accOf(key).fees += t.feeEur;
            }
          }
          break;
        case "fee":
          if (inA) {
            if (tracks) cash.set(A, (cash.get(A) ?? 0) + t.cashAcct);
            if (live) accOf(key).fees += t.grossEur;
          }
          break;
        case "deposit":
        case "withdrawal":
          if (inA && tracks) cash.set(A, (cash.get(A) ?? 0) + t.cashAcct);
          break;
        case "transfer": {
          if (!tx.assetId) break;
          const B = tx.toAccountId ?? A;
          const value = t.qty * px(tx.assetId)[i]!;
          // Sale de un activo y entra en otro por lo mismo: lo que valía el origen ese día.
          if (inA) {
            const h = heldOf(tx.assetId);
            h.qty -= t.qty;
            h.sold += value;
          }
          if (inScope(B)) {
            const h = heldOf(tx.toAssetId ?? tx.assetId);
            h.qty += t.toQty;
            h.bought += value;
          }
          if (inA && t.cashEur !== 0) {
            if (tracks) cash.set(A, (cash.get(A) ?? 0) + t.cashAcct);
            if (live) accOf(key).fees += -t.cashEur;
          }
          break;
        }
      }
    }

    for (const [assetId, h] of held) {
      if (Math.abs(h.qty) < 1e-9) h.qty = 0;
      const value = h.qty * px(assetId)[i]!;
      if (live) {
        const gain = value - h.value - h.bought + h.sold;
        const ccy = assets.get(assetId)?.currency ?? "EUR";
        let fx = 0;
        if (i > 0 && ccy !== "EUR" && h.value !== 0) {
          const f = fxOf(ccy);
          fx = h.value * (f[i - 1]! / f[i]! - 1);
        }
        if (gain !== 0 || fx !== 0) {
          const a = accOf(assetId);
          a.fx += fx;
          a.price += gain - fx;
        }
      }
      h.value = value;
      h.bought = 0;
      h.sold = 0;
      if (h.qty === 0 && value === 0) held.delete(assetId);
    }
  }

  const rows: AttributionRow[] = [];
  const sum: Acc = { price: 0, fx: 0, income: 0, fees: 0 };
  for (const [key, a] of acc) {
    sum.price += a.price;
    sum.fx += a.fx;
    sum.income += a.income;
    sum.fees += a.fees;
    const total = a.price + a.fx + a.income - a.fees;
    if ([a.price, a.fx, a.income, a.fees].every((v) => Math.abs(v) < EPS)) continue;
    rows.push({ asset: key ? (assets.get(key) ?? null) : null, priceEur: r2(a.price), fxEur: r2(a.fx), incomeEur: r2(a.income), feesEur: neg(a.fees), totalEur: r2(total) });
  }
  rows.sort((x, y) => y.totalEur - x.totalEur || (x.asset?.name ?? "").localeCompare(y.asset?.name ?? ""));
  return {
    rows,
    priceEur: r2(sum.price),
    fxEur: r2(sum.fx),
    incomeEur: r2(sum.income),
    feesEur: neg(sum.fees),
    totalEur: r2(sum.price + sum.fx + sum.income - sum.fees),
  };
}
