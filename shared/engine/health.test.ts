import { describe, expect, it } from "vitest";
import type { Point } from "../types.ts";
import { fxHealth, parseFailure, priceHealth, sessionsBetween, splitMismatches } from "./health.ts";

// 2026-11-24 es martes.
const TODAY = "2026-11-24";
const at = (date: string): Point[] => [[date, 10]];
const etf = { kind: "etf", priceSource: "yahoo" } as const;

describe("salud de los precios", () => {
  it("cuenta solo las sesiones ya cerradas entre el último precio y hoy", () => {
    expect(sessionsBetween("2026-11-23", TODAY, false)).toBe(0);
    expect(sessionsBetween("2026-11-20", TODAY, false)).toBe(1); // viernes → martes: falta el lunes
    expect(sessionsBetween("2026-11-20", TODAY, true)).toBe(3); // sábado, domingo y lunes
  });

  it("da por bueno el cierre de ayer y tolera un festivo en los cotizados", () => {
    expect(priceHealth(etf, at("2026-11-23"), null, null, TODAY).status).toBe("ok");
    expect(priceHealth(etf, at("2026-11-20"), null, null, TODAY).status).toBe("ok");
    const late = priceHealth(etf, at("2026-11-19"), null, null, TODAY);
    expect(late.status).toBe("late");
    expect(late.ageDays).toBe(5);
    expect(late.missed).toBe(2);
  });

  it("no avisa en fin de semana por el cierre del viernes", () => {
    expect(priceHealth(etf, at("2026-11-20"), null, null, "2026-11-22").status).toBe("ok");
  });

  it("es más estricta con las criptomonedas y más paciente con los fondos", () => {
    const crypto = { kind: "crypto", priceSource: "yahoo" } as const;
    expect(priceHealth(crypto, at("2026-11-23"), null, null, TODAY).status).toBe("ok");
    expect(priceHealth(crypto, at("2026-11-22"), null, null, TODAY).status).toBe("late");
    const fund = { kind: "fund", priceSource: "ft" } as const;
    expect(priceHealth(fund, at("2026-11-18"), null, null, TODAY).status).toBe("ok"); // faltan jueves, viernes y lunes
    expect(priceHealth(fund, at("2026-11-17"), null, null, TODAY).status).toBe("late");
  });

  it("señala el fallo solo si es posterior a la última descarga correcta", () => {
    const failed = { at: "2026-11-24T08:00:00.000Z", message: "HTTP 429" };
    expect(priceHealth(etf, at("2026-11-23"), "2026-11-23T20:00:00.000Z", failed, TODAY).status).toBe("failed");
    const recovered = priceHealth(etf, at("2026-11-23"), "2026-11-24T09:00:00.000Z", failed, TODAY);
    expect(recovered.status).toBe("ok");
    expect(recovered.failure).toBeNull();
  });

  it("distingue manual, sin precio y sin descargar todavía", () => {
    expect(priceHealth({ kind: "crypto", priceSource: "manual" }, at("2026-07-05"), null, null, TODAY).status).toBe("manual");
    expect(priceHealth({ kind: "other", priceSource: "manual" }, [], null, null, TODAY).status).toBe("none");
    expect(priceHealth(etf, undefined, null, null, TODAY).status).toBe("none");
  });

  it("lee el fallo guardado y descarta lo que no lo sea", () => {
    expect(parseFailure(JSON.stringify({ at: "x", message: "y" }))).toEqual({ at: "x", message: "y" });
    expect(parseFailure("")).toBeNull();
    expect(parseFailure("no es json")).toBeNull();
  });

  it("avisa de un tipo de cambio atrasado", () => {
    expect(fxHealth([["2026-11-23", 1.05]], TODAY).late).toBe(false);
    expect(fxHealth([["2026-11-18", 1.05]], TODAY).late).toBe(true);
    expect(fxHealth(undefined, TODAY).late).toBe(true);
  });
});

describe("splits que faltan", () => {
  const close = (prices: Record<string, number>) => (_id: string, date: string) => prices[date] ?? null;
  const tx = (date: string, price: number) => ({ type: "buy", assetId: "n", date, price });
  it("una compra a 1.200 con un histórico de 120 ese día es un split 10:1 sin registrar", () => {
    const got = splitMismatches([tx("2023-05-02", 1200), tx("2024-01-10", 2500)], close({ "2023-05-02": 120, "2024-01-10": 250 }), () => 1, () => false);
    expect(got.get("n")).toBe(10);
  });
  it("con el split ya registrado, o con precios normales, no avisa", () => {
    expect(splitMismatches([tx("2023-05-02", 1200)], close({ "2023-05-02": 120 }), () => 10, () => false).size).toBe(0);
    expect(splitMismatches([tx("2023-05-02", 121)], close({ "2023-05-02": 120 }), () => 1, () => false).size).toBe(0);
  });
});

describe("festivos de las bolsas", () => {
  const etf = { kind: "etf" as const, priceSource: "xetra" as const, currency: "EUR" };
  const at = (d: string): Point[] => [[d, 100]];
  it("Semana Santa no es un precio atrasado: el jueves santo es la última sesión hasta el martes", () => {
    // 2026: Viernes Santo 3 de abril, Lunes de Pascua 6 de abril.
    expect(sessionsBetween("2026-04-02", "2026-04-07", false, "eu")).toBe(0);
    expect(priceHealth(etf, at("2026-04-02"), null, null, "2026-04-08").status).toBe("ok");
  });
  it("Navidad en Europa (24, 25, 26 y 31) y festivos de EE. UU.", () => {
    expect(sessionsBetween("2025-12-23", "2025-12-29", false, "eu")).toBe(0);
    // Acción de Gracias 2026: jueves 26 de noviembre.
    expect(sessionsBetween("2026-11-25", "2026-11-27", false, "us")).toBe(0);
    // 4 de julio de 2026 cae en sábado: se cierra el viernes 3.
    expect(sessionsBetween("2026-07-02", "2026-07-06", false, "us")).toBe(0);
    expect(sessionsBetween("2026-07-02", "2026-07-06", false, "eu")).toBe(1);
  });
});
