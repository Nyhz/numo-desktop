import { describe, expect, it } from "vitest";
import type { Account, AppState, Asset, Tx } from "../types.ts";
import { attribution } from "./attribution.ts";
import { GOLDEN_STATE, GOLDEN_TODAY } from "./golden/portfolio.ts";
import { buildLedger } from "./ledger.ts";
import { buildTimeline, indexOfDate, periodStats } from "./timeline.ts";

let seq = 0;
const acct = (id: string, over: Partial<Account> = {}): Account => ({ id, name: id, institution: "", kind: "broker", currency: "EUR", color: 1, trackCash: false, country: "ES", archived: false, createdAt: "2020-01-01T00:00:00Z", ...over });
const asset = (id: string, over: Partial<Asset> = {}): Asset => ({ id, name: id, kind: "stock", symbol: id, isin: null, currency: "EUR", priceSource: "yahoo", goalId: null, planExcluded: false, createdAt: "2020-01-01T00:00:00Z", ...over });
const tx = (over: Partial<Tx> & Pick<Tx, "date" | "type" | "accountId">): Tx => ({
  id: `t${++seq}`,
  assetId: null,
  quantity: null,
  price: null,
  amount: null,
  currency: "EUR",
  fxRate: 1,
  fee: 0,
  feeCurrency: over.currency ?? "EUR",
  taxSource: 0,
  taxHome: 0,
  toAccountId: null,
  toAssetId: null,
  toQuantity: null,
  note: "",
  createdAt: `2020-01-01T00:00:${String(seq).padStart(2, "0")}Z`,
  ...over,
});
const state = (over: Partial<AppState>): AppState => ({ accounts: [acct("A")], assets: [asset("X")], txs: [], prices: {}, fx: {}, splits: {}, goals: [], properties: [], mortgages: [], mortgageEvents: [], valuations: [], filings: [], closings: [], lastSync: null, ...over });

const run = (s: AppState, today: string, fromDate: string | null = null, scope: Set<string> | null = null) => {
  const ledger = buildLedger(s);
  const tl = buildTimeline(ledger, s, scope, today);
  const from = fromDate ? indexOfDate(tl, fromDate) : -1;
  return { a: attribution(ledger, s, scope, tl, from, tl.n - 1), stats: periodStats(tl, from, tl.n - 1) };
};

describe("de dónde viene la ganancia", () => {
  it("separa precio, cobrado y comisiones en un activo en euros", () => {
    const s = state({
      txs: [
        tx({ date: "2024-01-10", type: "buy", accountId: "A", assetId: "X", quantity: 10, price: 100, fee: 5 }),
        tx({ date: "2024-03-01", type: "dividend", accountId: "A", assetId: "X", amount: 20, taxHome: 3.8 }),
      ],
      prices: { X: [["2024-01-10", 100], ["2024-06-28", 120]] },
    });
    const { a, stats } = run(s, "2024-06-30");
    // Precio: 10 × (120 − 100) = 200 · cobrado: 20 − 3,80 = 16,20 · comisiones: −5.
    expect(a).toMatchObject({ priceEur: 200, fxEur: 0, incomeEur: 16.2, feesEur: -5, totalEur: 211.2 });
    expect(a.totalEur).toBeCloseTo(stats.gain, 2);
    expect(a.rows).toHaveLength(1);
    expect(a.rows[0]).toMatchObject({ priceEur: 200, fxEur: 0, incomeEur: 16.2, feesEur: -5, totalEur: 211.2 });
  });

  it("lo que mueve el cambio va a divisa y lo que mueve la cotización, a precio", () => {
    const usd = asset("U", { currency: "USD" });
    const buy = tx({ date: "2024-01-10", type: "buy", accountId: "A", assetId: "U", quantity: 10, price: 100, currency: "USD", fxRate: 1.25 });
    // Solo se mueve el cambio: 1.000 USD pasan de valer 800 € a valer 1.000 €.
    const onlyFx = run(state({ assets: [usd], txs: [buy], prices: { U: [["2024-01-10", 100]] }, fx: { USD: [["2024-01-10", 1.25], ["2024-06-28", 1]] } }), "2024-06-30");
    expect(onlyFx.a).toMatchObject({ priceEur: 0, fxEur: 200, totalEur: 200 });
    // Solo se mueve la cotización: de 100 a 110 USD con el cambio quieto.
    const onlyPrice = run(state({ assets: [usd], txs: [buy], prices: { U: [["2024-01-10", 100], ["2024-06-28", 110]] }, fx: { USD: [["2024-01-10", 1.25]] } }), "2024-06-30");
    expect(onlyPrice.a).toMatchObject({ priceEur: 80, fxEur: 0, totalEur: 80 });
    // Las dos cosas en días distintos: +10 % en dólares (80 €) y después el cambio sobre 1.100 USD (220 €).
    const both = run(state({ assets: [usd], txs: [buy], prices: { U: [["2024-01-10", 100], ["2024-03-01", 110]] }, fx: { USD: [["2024-01-10", 1.25], ["2024-06-28", 1]] } }), "2024-06-30");
    expect(both.a).toMatchObject({ priceEur: 80, fxEur: 220, totalEur: 300 });
    expect(both.a.totalEur).toBeCloseTo(both.stats.gain, 2);
  });

  it("un periodo solo cuenta lo suyo, e incluye lo que se vendió entero dentro de él", () => {
    const s = state({
      assets: [asset("X"), asset("Y")],
      txs: [
        tx({ date: "2023-01-10", type: "buy", accountId: "A", assetId: "X", quantity: 10, price: 100 }),
        tx({ date: "2023-01-10", type: "buy", accountId: "A", assetId: "Y", quantity: 5, price: 40 }),
        tx({ date: "2024-02-01", type: "sell", accountId: "A", assetId: "Y", quantity: 5, price: 70, fee: 2 }),
      ],
      prices: { X: [["2023-01-10", 100], ["2023-12-29", 150], ["2024-06-28", 140]], Y: [["2023-01-10", 40], ["2023-12-29", 60], ["2024-06-28", 90]] },
    });
    const { a, stats } = run(s, "2024-06-30", "2023-12-31");
    // X: 10 × (140 − 150) = −100 · Y: vendido a 70 cuando cerró el año a 60: 5 × 10 = 50, menos 2 de comisión.
    expect(a.rows.map((r) => [r.asset?.id, r.priceEur, r.feesEur, r.totalEur])).toEqual([["Y", 50, -2, 48], ["X", -100, 0, -100]]);
    expect(a.totalEur).toBe(-52);
    expect(a.totalEur).toBeCloseTo(stats.gain, 2);
  });

  it("un traspaso entre fondos no crea ni destruye ganancia", () => {
    const s = state({
      assets: [asset("F1", { kind: "fund" }), asset("F2", { kind: "fund" })],
      txs: [
        tx({ date: "2024-01-10", type: "buy", accountId: "A", assetId: "F1", quantity: 10, price: 100 }),
        tx({ date: "2024-03-01", type: "transfer", accountId: "A", assetId: "F1", quantity: 10, toAssetId: "F2", toQuantity: 24 }),
      ],
      prices: { F1: [["2024-01-10", 100], ["2024-03-01", 120]], F2: [["2024-03-01", 50], ["2024-06-28", 55]] },
    });
    const { a, stats } = run(s, "2024-06-30");
    // F1 gana 200 hasta el traspaso; F2 recibe 1.200 € en 24 participaciones a 50 y sube a 55: 120.
    expect(a.rows.map((r) => [r.asset?.id, r.totalEur])).toEqual([["F1", 200], ["F2", 120]]);
    expect(a.totalEur).toBeCloseTo(stats.gain, 2);
  });

  it("cuadra con la ganancia de la cartera de referencia en cualquier periodo y con cualquier filtro", () => {
    const ledger = buildLedger(GOLDEN_STATE);
    const scopes: Array<Set<string> | null> = [null, ...GOLDEN_STATE.accounts.map((x) => new Set([x.id])), new Set(GOLDEN_STATE.accounts.filter((x) => x.kind !== "emergency").map((x) => x.id))];
    for (const scope of scopes) {
      const tl = buildTimeline(ledger, GOLDEN_STATE, scope, GOLDEN_TODAY);
      if (!tl.n) continue;
      for (const fromDate of [null, "2021-12-31", "2023-06-30", "2025-03-15", "2026-02-15"]) {
        const from = fromDate ? indexOfDate(tl, fromDate) : -1;
        const a = attribution(ledger, GOLDEN_STATE, scope, tl, from, tl.n - 1);
        const { gain } = periodStats(tl, from, tl.n - 1);
        expect(Math.abs(a.totalEur - gain), `${scope ? [...scope].join(",") : "todas"} desde ${fromDate ?? "el inicio"}`).toBeLessThan(0.02);
        expect(a.priceEur + a.fxEur + a.incomeEur + a.feesEur).toBeCloseTo(a.totalEur, 1);
        expect(a.rows.reduce((sum, r) => sum + r.totalEur, 0)).toBeCloseTo(a.totalEur, 0);
      }
    }
  });
});
