// Cartera de referencia: el seguro de que las cifras del pasado no cambian.
//
// Numo se usa durante décadas y lo que dice de un ejercicio ya declarado tiene que
// seguir diciéndolo siempre. Este test calcula con el motor una cartera fija
// (`golden/portfolio.ts`) y compara el resultado, cifra a cifra y sin redondear,
// con los JSON guardados en `golden/`: el informe de cada año, las pérdidas
// pendientes, las posiciones y la serie de valor.
//
// LA REGLA: si este test falla después de un cambio, es que han cambiado cifras
// del pasado. Los JSON solo se regeneran (`pnpm test -u`) cuando el cambio es
// intencionado y se puede explicar cada diferencia del diff, una por una. Si no
// se puede explicar, lo que está mal es el cambio, no el JSON.
//
// Además de las fotos hay comprobaciones hechas a mano, con la cuenta escrita al
// lado: sirven para que una persona pueda verificar que las fotos parten de
// cifras correctas y no solo de «lo que salía aquel día».

import { describe, expect, it } from "vitest";
import { accountInput, assetInput, txInput } from "../schema.ts";
import { holdsCash, type AppState, type Tx } from "../types.ts";
import { GOLDEN_STATE, GOLDEN_TODAY, GOLDEN_YEARS } from "./golden/portfolio.ts";
import { buildLedger } from "./ledger.ts";
import { buildYearReport, lossCarryover, taxYearBases } from "./reports.ts";
import { buildPositions, buildTimeline, dailyReturns, dateAt, indexOfDate, netInvested, twr } from "./timeline.ts";

const state = GOLDEN_STATE;
const today = GOLDEN_TODAY;
const ledger = buildLedger(state);
const timeline = buildTimeline(ledger, state, null, today);
const positions = buildPositions(ledger, state, null, today);
const reports = new Map(GOLDEN_YEARS.map((year) => [year, buildYearReport(ledger, state, timeline, null, year, today)]));
const report = (year: number) => reports.get(year)!;
const carryover = lossCarryover(taxYearBases(ledger, null));

/** Texto que se guarda en disco: JSON legible, sin redondear nada. */
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const file = (name: string): string => `./golden/${name}.json`;

/**
 * Copia para guardar: el activo y la cuenta incrustados se quedan en su id
 * (`asset` → `assetId`, `account` → `accountId`) y todo lo demás pasa tal cual.
 * Un campo nuevo en el informe aparece solo en la foto.
 */
const slim = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(slim);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (key === "asset" || key === "account") out[`${key}Id`] = (v as { id: string } | null)?.id ?? null;
    else out[key] = slim(v);
  }
  return out;
};

/** Mapa de series → valor de cada una en el día `i`, con las claves ordenadas. */
const at = (series: Map<string, Float64Array>, i: number): Record<string, number> =>
  Object.fromEntries([...series].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, values]) => [key, values[i]!]));

describe("cartera de referencia: la cartera es válida", () => {
  it("el libro no tiene incidencias", () => {
    expect(ledger.issues).toEqual([]);
  });

  it("cada cuenta, activo y operación pasa la validación de la app", () => {
    for (const a of state.accounts) {
      expect(accountInput.safeParse(a).success, a.id).toBe(true);
      expect(a.trackCash, a.id).toBe(holdsCash(a.kind));
    }
    for (const a of state.assets) expect(assetInput.safeParse(a).success, a.id).toBe(true);
    for (const t of state.txs) {
      const { id, createdAt, ...input } = t;
      const parsed = txInput.safeParse(input);
      expect(parsed.success, id).toBe(true);
      // Ya está en la forma en que la app la guardaría: validarla no le cambia nada.
      expect(parsed.data, id).toEqual(input);
      expect(createdAt.slice(0, 10), id).toBe(t.date);
      expect(checkTx(t, state), id).toBeNull();
    }
    const ids = [...state.accounts, ...state.assets, ...state.txs].map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("cartera de referencia: cifras guardadas", () => {
  for (const year of GOLDEN_YEARS) {
    it(`informe de ${year}`, async () => {
      await expect(json(slim(report(year)))).toMatchFileSnapshot(file(`informe-${year}`));
    });
  }

  it("pérdidas pendientes de compensar", async () => {
    await expect(json(carryover)).toMatchFileSnapshot(file("perdidas"));
  });

  it("posiciones a día de hoy", async () => {
    await expect(json({ today, positions: slim(positions) })).toMatchFileSnapshot(file("posiciones"));
  });

  it("serie de valor, al cierre de cada trimestre", async () => {
    const returns = dailyReturns(timeline);
    const invested = netInvested(timeline);
    // Entradas y salidas acumuladas: cualquier flujo que cambie de día o de importe se nota.
    const inflow = new Float64Array(timeline.n);
    const outflow = new Float64Array(timeline.n);
    for (let i = 0; i < timeline.n; i++) {
      inflow[i] = (i ? inflow[i - 1]! : 0) + timeline.inflow[i]!;
      outflow[i] = (i ? outflow[i - 1]! : 0) + timeline.outflow[i]!;
    }
    const quarterEnds = GOLDEN_YEARS.flatMap((y) => [`${y}-03-31`, `${y}-06-30`, `${y}-09-30`, `${y}-12-31`]);
    const rows = quarterEnds.map((date) => {
      const i = indexOfDate(timeline, date);
      expect(dateAt(timeline, i)).toBe(date);
      return {
        date,
        total: timeline.total[i]!,
        netInvested: invested[i]!,
        inflow: inflow[i]!,
        outflow: outflow[i]!,
        /** Rentabilidad acumulada ponderada por tiempo desde el primer día. */
        twr: twr(returns, -1, i),
        byAccount: at(timeline.byAccount, i),
        byKind: at(timeline.byKind, i),
        cash: at(timeline.cash, i),
      };
    });
    await expect(json({ start: dateAt(timeline, 0), days: timeline.n, quarters: rows })).toMatchFileSnapshot(file("serie"));
  });
});

describe("cartera de referencia: cuentas hechas a mano", () => {
  const matchesOf = (sellTxId: string) => ledger.matches.filter((m) => m.sellTxId === sellTxId);
  const gainsOf = (year: number, sellTxId: string) => report(year).gains.filter((g) => g.sellTxId === sellTxId);
  const incomeOf = (year: number, txId: string) => report(year).income.find((r) => r.txId === txId)!;
  const position = (assetId: string) => positions.find((p) => p.asset.id === assetId)!;

  it("primera venta del ETF (2021): sale del lote más antiguo", () => {
    // Lote 1: 20 uds. × 80,00 + 2,00 de comisión = 1.602,00
    // Coste de las 10 vendidas: 1.602,00 × 10 / 20 = 801,00
    // Venta: 10 × 95,00 − 2,00 de comisión = 948,00
    // Ganancia: 948,00 − 801,00 = 147,00
    expect(matchesOf("world-sell-1")).toEqual([
      expect.objectContaining({ acqDate: "2021-01-11", qty: 10, costEur: 801, proceedsEur: 948, gainEur: 147 }),
    ]);
    expect(report(2021).totals.netGainEur).toBe(147);
  });

  it("segunda venta del ETF (2024): cruza dos lotes y se apunta en el bróker nuevo", () => {
    // Venta: 20 × 110,00 − 3,00 = 2.197,00; a cada lote le tocan 10 uds. → 1.098,50
    // Resto del lote 1: 1.602,00 − 801,00 = 801,00 → ganancia 1.098,50 − 801,00 = 297,50
    // Lote 2: 15 × 88,00 + 2,00 = 1.322,00; 10 uds. → 1.322,00 × 10 / 15 = 881,33 → ganancia 217,17
    expect(matchesOf("world-sell-2")).toEqual([
      expect.objectContaining({ accountId: "acc-broker2", acqDate: "2021-01-11", qty: 10, costEur: 801, proceedsEur: 1098.5, gainEur: 297.5 }),
      expect.objectContaining({ accountId: "acc-broker2", acqDate: "2021-05-10", qty: 10, costEur: 881.33, proceedsEur: 1098.5, gainEur: 217.17 }),
    ]);
    // Tercera venta (2025): las 5 uds. que quedan del lote 2 se llevan todo su coste, 1.322,00 − 881,33 = 440,67.
    // Venta: 5 × 100,00 − 2,00 = 498,00 → ganancia 57,33
    expect(matchesOf("world-sell-3")).toEqual([expect.objectContaining({ acqDate: "2021-05-10", qty: 5, costEur: 440.67, proceedsEur: 498, gainEur: 57.33 })]);
  });

  it("el ETF queda repartido entre los dos brókeres con el coste a prorrata", () => {
    // Unidades: 20 + 15 − 10 + 10 = 35; 25 pasan al bróker nuevo; allí −20 + 8 − 5 = 8. En el antiguo quedan 10.
    // Lotes vivos: lote 3 (10 × 92,00 + 2,00 = 922,00) y lote 4 (8 × 118,00 + 1,00 = 945,00) → 1.867,00
    const p = position("as-world");
    expect(p.qty).toBe(18);
    expect(p.accounts).toEqual([
      { accountId: "acc-broker", qty: 10 },
      { accountId: "acc-broker2", qty: 8 },
    ]);
    expect(p.costEur).toBe(1867);
    // Valor: 18 × 131,00 (cierre de febrero de 2026) = 2.358,00
    expect(p.valueEur).toBe(2358);
  });

  it("dividendo en dólares con retención en origen y en España (2021)", () => {
    // 24,00 $ brutos a 1,21 $/€ = 19,83 €   (19,8347…)
    // Retención en origen: 3,60 $ = 2,98 €  (2,9752…)
    // Retención en España: 3,88 $ = 3,21 €  (3,2066…)
    // Neto: 19,83 − 2,98 − 3,21 = 13,64 €. Cada importe se pasa a euros por separado y el
    // neto es su resta: no es (24,00 − 3,60 − 3,88) / 1,21 = 13,65.
    expect(incomeOf(2021, "tech-div-2021")).toMatchObject({ country: "US", grossNative: 24, fxRate: 1.21, grossEur: 19.83, taxSourceEur: 2.98, taxHomeEur: 3.21, netEur: 13.64 });
    // Dividendo español de 2023: 25,00 brutos − 4,75 (19 %) = 20,25
    expect(incomeOf(2023, "bank-div-2023")).toMatchObject({ country: "ES", grossEur: 25, taxSourceEur: 0, taxHomeEur: 4.75, netEur: 20.25 });
  });

  it("acciones tras el split y venta en dólares (2024)", () => {
    // Unidades: 10 compradas antes del split 4×1 → 40; + 10 compradas después − 30 vendidas = 20
    expect(position("as-tech").qty).toBe(20);
    // Lote 1: 2.400 $ / 1,20 + 2,00 € = 2.002,00 € por 40 acciones de hoy
    // Coste de las 30 vendidas: 2.002,00 × 30 / 40 = 1.501,50
    // Venta: 30 × 90 $ = 2.700 $ / 1,11 = 2.432,43 €; comisión 3 $ / 1,11 = 2,70 € → 2.429,73
    // Ganancia: 2.429,73 − 1.501,50 = 928,23
    expect(matchesOf("tech-sell-1")).toEqual([expect.objectContaining({ acqDate: "2021-03-08", qty: 30, costEur: 1501.5, proceedsEur: 2429.73, gainEur: 928.23 })]);
    // Lo que queda: 2.002,00 − 1.501,50 = 500,50, más el lote 2: 550 $ / 1,01 = 544,55 + 1 $ / 1,01 = 0,99 → 545,54
    expect(position("as-tech").costEur).toBe(1046.04);
  });

  it("traspaso entre fondos: sin ganancia al traspasar, y el reembolso hereda fechas y costes (2024)", () => {
    // El traspaso de 2023 no es una venta: ese año solo hay la venta del banco.
    expect(report(2023).gains.map((g) => g.sellTxId)).toEqual(["bank-sell-2"]);
    // Reembolso: 45 × 28,80 = 1.296,00
    //  · 40 part. heredadas del lote de 2021 (100 part., 1.000,00 €): 1.296,00 × 40 / 45 = 1.152,00 → +152,00
    //  · 5 de las 8 heredadas del lote de 2022 (20 part. de 50 → 480,00 × 20 / 50 = 192,00): coste 192,00 × 5 / 8 = 120,00;
    //    venta 1.296,00 − 1.152,00 = 144,00 → +24,00
    expect(gainsOf(2024, "global-sell-1")).toEqual([
      expect.objectContaining({ acqDate: "2021-02-15", qty: 40, acqValueEur: 1000, saleValueEur: 1152, gainEur: 152 }),
      expect.objectContaining({ acqDate: "2022-03-10", qty: 5, acqValueEur: 120, saleValueEur: 144, gainEur: 24 }),
    ]);
    // Quedan 3 part. heredadas (192,00 − 120,00 = 72,00) y las 10 compradas en 2023 (215,00).
    expect(position("as-fund-global")).toMatchObject({ qty: 13, costEur: 287 });
    // En el fondo de origen quedan 30 part. del lote de 2022: 480,00 − 192,00 = 288,00.
    expect(position("as-fund-bonds")).toMatchObject({ qty: 30, costEur: 288 });
  });

  it("pérdidas con recompra: se marcan para revisar en acciones, no en cripto", () => {
    // Banco, 2022: 200 × 2,40 − 3,00 = 477,00 frente a 200 × 3,00 + 3,00 = 603,00 → −126,00. Recompra a los 28 días.
    expect(gainsOf(2022, "bank-sell-1")).toEqual([expect.objectContaining({ gainEur: -126, review: true })]);
    // Ether, 2022: 0,25 × 1.000 − 1,00 = 249,00 frente a (0,75 × 2.800 + 5,00) × 0,25 / 0,75 = 701,67 → −452,67.
    // También se recompra al mes, pero las criptomonedas no tienen ventana de recompra.
    expect(gainsOf(2022, "ether-sell-1")).toEqual([expect.objectContaining({ acqValueEur: 701.67, saleValueEur: 249, gainEur: -452.67, review: false })]);
    // Banco, 2025: 300 × 3,50 − 3,00 = 1.047,00 frente a 300 × 4,00 + 3,00 = 1.203,00 → −156,00.
    // No hay recompra posterior, pero siguen en cartera las 100 compradas 28 días antes.
    expect(gainsOf(2025, "bank-sell-3")).toEqual([expect.objectContaining({ gainEur: -156, review: true })]);
    // Las ganancias nunca se marcan.
    expect(GOLDEN_YEARS.flatMap((y) => report(y).gains).filter((g) => g.gainEur >= 0 && g.review)).toEqual([]);
  });

  it("la pérdida de 2022 se arrastra y se acaba de compensar en 2024", () => {
    const [y2021, y2022, y2023, y2024, y2025] = carryover;
    expect(carryover.map((y) => y.year)).toEqual(GOLDEN_YEARS);
    expect(y2021).toMatchObject({ netGainEur: 147, pendingInEur: 0, pendingOut: [] });
    // 2022: −126,00 (banco) − 452,67 (ether) = −578,67
    // Rendimientos brutos: 24 $ / 1,04 = 23,08 + 16,00 + 45,00 = 84,08; su 25 % = 21,02 compensa pérdida del año.
    // Pendiente: 578,67 − 21,02 = 557,65, compensable hasta 2026.
    expect(y2022).toMatchObject({ netGainEur: -578.67, offsetByIncomeEur: 21.02, pendingOut: [{ year: 2022, lossEur: 557.65, until: 2026 }] });
    // 2023: ganancia de 269,00 (banco). Rendimientos: 30 $ / 1,09 = 27,52 + 25,00 + 120,00 = 172,52; su 25 % = 43,13.
    // Se compensan 269,00 + 43,13 = 312,13 y quedan 557,65 − 312,13 = 245,52.
    expect(y2023).toMatchObject({ netGainEur: 269, pendingInEur: 557.65, usedEur: 312.13, pendingOut: [{ year: 2022, lossEur: 245.52, until: 2026 }] });
    // 2024: 297,50 + 217,17 (ETF) + 928,23 (tecnológica) + 152,00 + 24,00 (fondo) = 1.618,90: absorbe todo lo pendiente.
    expect(y2024).toMatchObject({ netGainEur: 1618.9, pendingInEur: 245.52, usedEur: 245.52, expiredEur: 0, pendingOut: [] });
    // 2025: 57,33 (ETF) − 156,00 (banco) + 492,67 (ether: 0,5 × 3.800 − 4,00 = 1.896,00 − 1.403,33) = 394,00
    expect(y2025).toMatchObject({ netGainEur: 394, pendingInEur: 0, pendingOut: [] });
  });

  it("fondo de emergencia: saldo e intereses con su retención", () => {
    // Interés de 2025: 100,00 brutos − 19,00 de retención = 81,00
    expect(incomeOf(2025, "cash-int-2025")).toMatchObject({ type: "interest", grossEur: 100, taxHomeEur: 19, netEur: 81 });
    // Saldo a 31-12-2025: 6.000 + 1.500 − 800 + 1.000 − 500 = 7.200,00 de movimientos,
    // más intereses netos 19,44 + 36,45 + 97,20 + 121,50 + 81,00 = 355,59 → 7.555,59
    expect(report(2025).cash).toEqual([expect.objectContaining({ balance: 7555.59, balanceEur: 7555.59 })]);
    expect(report(2025).totals.cashEur).toBe(7555.59);
  });

  it("comisiones: las sueltas son gasto, las de compraventa ya van en cada ganancia", () => {
    // 2021: custodia de 6,00 como gasto. De compraventa: ETF 2 + 2 + 2, tecnológica 2, banco 3, ether 5 = 16,00
    expect(report(2021).totals).toMatchObject({ feesEur: 6, tradeFeesEur: 16 });
    // 2023: los 12,00 de cambiar el ETF de bróker son gasto; la única compraventa con comisión es la venta del banco (3,00).
    expect(report(2023).totals).toMatchObject({ feesEur: 12, tradeFeesEur: 3 });
  });
});

/**
 * Las reglas de `checkTx` de `src/data/store.ts`, copiadas: no se puede importar
 * de allí sin arrastrar la app entera. Devuelve el problema o null.
 */
function checkTx(t: Tx, s: AppState): string | null {
  const account = s.accounts.find((a) => a.id === t.accountId);
  const kind = (id: string | null) => s.assets.find((a) => a.id === id)?.kind;
  if (!account) return "la cuenta no existe";
  if (t.assetId && !kind(t.assetId)) return "el activo no existe";
  if (t.toAccountId && !s.accounts.some((a) => a.id === t.toAccountId)) return "la cuenta de destino no existe";
  if (t.toAssetId && !kind(t.toAssetId)) return "el activo de destino no existe";
  if (account.kind === "emergency" && (t.type === "buy" || t.type === "sell" || t.type === "dividend")) return "el fondo de emergencia no se invierte";
  if ((t.type === "deposit" || t.type === "withdrawal" || t.type === "interest") && !holdsCash(account.kind)) return "la cuenta no lleva efectivo";
  if (t.type === "transfer" && (t.toAccountId ?? t.accountId) === t.accountId && (t.toAssetId ?? t.assetId) === t.assetId) return "traspaso con el mismo origen y destino";
  if (t.type === "transfer" && t.toAssetId && t.toAssetId !== t.assetId && (kind(t.assetId) !== "fund" || kind(t.toAssetId) !== "fund")) return "solo se traspasa de fondo a fondo";
  return null;
}
