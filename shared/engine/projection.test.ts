import { describe, expect, it } from "vitest";
import { monthlyWithdrawal, monthsToReach, projectPortfolio, projectScenarios, projectionDates } from "./projection.ts";

describe("proyección del patrimonio", () => {
  it("sin rentabilidad, solo suma las aportaciones", () => {
    expect(projectPortfolio(1000, 100, 0, 3)).toEqual([1000, 1100, 1200, 1300]);
  });

  it("la rentabilidad anual se reparte mes a mes y compone exactamente a un año", () => {
    const v = projectPortfolio(10000, 0, 6, 24);
    expect(v[12]).toBeCloseTo(10600, 6);
    expect(v[24]).toBeCloseTo(11236, 6);
    // Con aportaciones, cada una rinde desde el mes en que entra.
    const withFlows = projectPortfolio(0, 100, 12, 12);
    expect(withFlows[12]).toBeGreaterThan(1200);
    expect(withFlows[12]).toBeLessThan(1200 * 1.12);
  });

  it("dice en qué mes se alcanza un objetivo, o que no se alcanza", () => {
    const v = projectPortfolio(1000, 100, 0, 12);
    expect(monthsToReach(v, 1000)).toBe(0);
    expect(monthsToReach(v, 1450)).toBe(5);
    expect(monthsToReach(v, 1_000_000)).toBeNull();
    expect(projectionDates("2026-01-31", 2)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
  });

  it("los escenarios son la misma cuenta con un margen por debajo y por encima", () => {
    const [low, mid, high] = projectScenarios(120_000, 800, 5, 2, 240);
    expect([low!.annualPct, mid!.annualPct, high!.annualPct]).toEqual([3, 5, 7]);
    expect(mid!.values).toEqual(projectPortfolio(120_000, 800, 5, 240));
    // A 20 años: unos 478.000, 643.000 y 870.000 €.
    expect(Math.round(low!.values[240]! / 1000)).toBe(478);
    expect(Math.round(mid!.values[240]! / 1000)).toBe(643);
    expect(Math.round(high!.values[240]! / 1000)).toBe(870);
    // Sin margen no hay más que el central.
    expect(projectScenarios(1000, 0, 5, 0, 12).map((s) => s.key)).toEqual(["mid"]);
  });

  it("la retirada mensual es el porcentaje anual de la cartera, entre doce", () => {
    expect(monthlyWithdrawal(600_000, 4)).toBeCloseTo(2000, 9);
    expect(monthlyWithdrawal(600_000, 3.5)).toBeCloseTo(1750, 9);
    expect(monthlyWithdrawal(-5, 4)).toBe(0);
  });
});
