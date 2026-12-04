import { describe, expect, it } from "vitest";
import { buildLedger } from "./ledger.ts";
import { buildYearReport } from "./reports.ts";
import { buildTimeline } from "./timeline.ts";
import { closedYearOf, closingDrift, closingFigures, closingId } from "./closing.ts";
import { GOLDEN_STATE, GOLDEN_TODAY } from "./golden/portfolio.ts";
import type { AppState, YearClosing } from "../types.ts";

const figures = (state: AppState, year: number) => {
  const ledger = buildLedger(state);
  return closingFigures(buildYearReport(ledger, state, buildTimeline(ledger, state, null, GOLDEN_TODAY), null, year, GOLDEN_TODAY));
};

describe("cierre de ejercicio", () => {
  it("lo guardado al cerrar coincide con lo que sale si nada cambia", () => {
    for (const year of [2021, 2022, 2023, 2024, 2025]) {
      const saved = figures(GOLDEN_STATE, year);
      // Lo que se guarda pasa por JSON (base de datos, copias): tiene que sobrevivir al viaje.
      expect(closingDrift(JSON.parse(JSON.stringify(saved)), figures(GOLDEN_STATE, year))).toBeNull();
    }
    expect(figures(GOLDEN_STATE, 2024).gains.length).toBeGreaterThan(2);
    expect(figures(GOLDEN_STATE, 2024).income.length).toBeGreaterThan(0);
  });

  it("editar una venta de un año cerrado se nota, con la línea y los totales que cambian", () => {
    const saved = figures(GOLDEN_STATE, 2024);
    const sale = GOLDEN_STATE.txs.find((t) => t.type === "sell" && t.date.startsWith("2024"))!;
    const edited: AppState = { ...GOLDEN_STATE, txs: GOLDEN_STATE.txs.map((t) => (t.id === sale.id ? { ...t, price: (t.price ?? 0) + 1 } : t)) };
    const drift = closingDrift(saved, figures(edited, 2024))!;
    expect(drift).not.toBeNull();
    expect(drift.totals.map((t) => t.key)).toEqual(expect.arrayContaining(["netGainEur", "saleValueEur"]));
    expect(drift.lines.every((l) => l.kind === "gain" && l.change === "changed")).toBe(true);
    const total = drift.totals.find((t) => t.key === "saleValueEur")!;
    expect(total.now).toBeGreaterThan(total.was);
    // Los demás años no se enteran.
    expect(closingDrift(figures(GOLDEN_STATE, 2023), figures(edited, 2023))).toBeNull();
  });

  it("cambiar una compra antigua altera la venta posterior que la consume", () => {
    const saved = figures(GOLDEN_STATE, 2024);
    const sold = new Set(GOLDEN_STATE.txs.filter((t) => t.type === "sell" && t.date.startsWith("2024")).map((t) => t.assetId));
    const buy = GOLDEN_STATE.txs.find((t) => t.type === "buy" && t.date < "2024" && sold.has(t.assetId))!;
    const edited: AppState = { ...GOLDEN_STATE, txs: GOLDEN_STATE.txs.map((t) => (t.id === buy.id ? { ...t, fee: t.fee + 5 } : t)) };
    const drift = closingDrift(saved, figures(edited, 2024));
    expect(drift?.totals.some((t) => t.key === "acqValueEur")).toBe(true);
  });

  it("un cobro borrado o añadido aparece como línea que falta o que sobra", () => {
    const saved = figures(GOLDEN_STATE, 2023);
    const dividend = GOLDEN_STATE.txs.find((t) => t.type === "dividend" && t.date.startsWith("2023"))!;
    const without: AppState = { ...GOLDEN_STATE, txs: GOLDEN_STATE.txs.filter((t) => t.id !== dividend.id) };
    expect(closingDrift(saved, figures(without, 2023))!.lines).toEqual([expect.objectContaining({ kind: "income", change: "removed", now: null })]);
    expect(closingDrift(figures(without, 2023), saved)!.lines).toEqual([expect.objectContaining({ kind: "income", change: "added", was: null })]);
  });

  it("un céntimo de ruido en los decimales no es un cambio", () => {
    const saved = figures(GOLDEN_STATE, 2024);
    const noisy = { ...saved, totals: { ...saved.totals, netGainEur: saved.totals.netGainEur! + 0.0000001 }, gains: saved.gains.map((g) => ({ ...g, gain: g.gain + 1e-9 })) };
    expect(closingDrift(saved, noisy)).toBeNull();
  });

  it("sabe qué fechas caen en un año cerrado", () => {
    const closing = (year: number): YearClosing => ({ id: closingId(year), year, closedAt: "2026-01-10T10:00:00.000Z", figures: figures(GOLDEN_STATE, year), createdAt: "2026-01-10T10:00:00.000Z" });
    const closings = [closing(2023), closing(2024)];
    expect(closedYearOf(closings, "2025-03-01")).toBeNull();
    expect(closedYearOf(closings, "2025-03-01", "2024-12-31")).toBe(2024);
    expect(closedYearOf(closings, null, undefined, "2023-01-01")).toBe(2023);
    expect(closedYearOf([], "2024-05-05")).toBeNull();
  });
});
