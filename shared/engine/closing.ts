import type { ClosingFigures, YearClosing } from "../types.ts";
import type { YearReport } from "./reports.ts";

// Cierre de ejercicio. Cerrar un año guarda sus cifras fiscales tal como salen
// ese día. Nada de lo que hay aquí calcula impuestos: solo compara lo guardado
// con lo que el motor da hoy, para avisar si el pasado ha cambiado (una operación
// editada, una regla nueva, un fallo corregido en el cálculo).

export const closingId = (year: number): string => `cierre-${year}`;

/** Totales que se vigilan y cómo se llaman en pantalla. Posiciones y efectivo no: dependen de precios que las fuentes revisan. */
export const WATCHED_TOTALS: ReadonlyArray<readonly [key: keyof YearReport["totals"], label: string]> = [
  ["netGainEur", "Resultado de ventas"],
  ["gainsEur", "Ganancias"],
  ["lossesEur", "Pérdidas"],
  ["saleValueEur", "Valor de transmisión"],
  ["acqValueEur", "Valor de adquisición"],
  ["dividendsGrossEur", "Dividendos brutos"],
  ["interestGrossEur", "Intereses brutos"],
  ["taxSourceEur", "Retención en origen"],
  ["taxHomeEur", "Retención en España"],
  ["incomeNetEur", "Cobrado neto"],
  ["feesEur", "Otros gastos"],
];

/** Lo que se guarda de un informe al cerrar su ejercicio. Siempre con todas las cuentas. */
export function closingFigures(report: YearReport): ClosingFigures {
  const order = new Map<string, number>();
  return {
    totals: { ...report.totals },
    gains: report.gains.map((g) => {
      const n = order.get(g.sellTxId) ?? 0;
      order.set(g.sellTxId, n + 1);
      return { k: `${g.sellTxId}#${n}`, name: g.asset.name, qty: g.qty, acq: g.acqDate, cost: g.acqValueEur, date: g.sellDate, value: g.saleValueEur, gain: g.gainEur };
    }),
    income: report.income.map((r) => ({ k: r.txId, name: r.asset?.name ?? (r.type === "interest" ? `Intereses · ${r.account.name}` : r.account.name), date: r.date, gross: r.grossEur, src: r.taxSourceEur, home: r.taxHomeEur, net: r.netEur })),
  };
}

export type Drift = {
  /** Totales que ya no coinciden. */
  totals: Array<{ key: string; label: string; was: number; now: number }>;
  /** Líneas que han aparecido, desaparecido o cambiado de importe. */
  lines: Array<{ kind: "gain" | "income"; change: "added" | "removed" | "changed"; name: string; date: string; was: number | null; now: number | null }>;
};

const cents = (a: number, b: number) => Math.abs(a - b) < 0.005;
const sameQty = (a: number, b: number) => Math.abs(a - b) < 1e-8;

/** En qué se diferencia lo guardado al cerrar de lo que sale hoy; null si nada ha cambiado. */
export function closingDrift(saved: ClosingFigures, now: ClosingFigures): Drift | null {
  const totals = WATCHED_TOTALS.flatMap(([key, label]) => {
    const [was, current] = [saved.totals[key] ?? 0, now.totals[key] ?? 0];
    return cents(was, current) ? [] : [{ key, label, was, now: current }];
  });
  const lines: Drift["lines"] = [];
  const compare = <T extends { k: string; name: string; date: string }>(kind: "gain" | "income", before: T[], after: T[], amount: (x: T) => number, same: (a: T, b: T) => boolean) => {
    const current = new Map(after.map((x) => [x.k, x]));
    for (const a of before) {
      const b = current.get(a.k);
      current.delete(a.k);
      if (!b) lines.push({ kind, change: "removed", name: a.name, date: a.date, was: amount(a), now: null });
      else if (!same(a, b)) lines.push({ kind, change: "changed", name: b.name, date: b.date, was: amount(a), now: amount(b) });
    }
    for (const b of current.values()) lines.push({ kind, change: "added", name: b.name, date: b.date, was: null, now: amount(b) });
  };
  compare(
    "gain",
    saved.gains ?? [],
    now.gains ?? [],
    (g) => g.gain,
    (a, b) => a.acq === b.acq && a.date === b.date && sameQty(a.qty, b.qty) && cents(a.cost, b.cost) && cents(a.value, b.value) && cents(a.gain, b.gain),
  );
  compare(
    "income",
    saved.income ?? [],
    now.income ?? [],
    (r) => r.gross,
    (a, b) => a.date === b.date && cents(a.gross, b.gross) && cents(a.src, b.src) && cents(a.home, b.home) && cents(a.net, b.net),
  );
  return totals.length || lines.length ? { totals, lines } : null;
}

/** Los años cerrados. */
export const closedYears = (closings: YearClosing[]): Set<number> => new Set(closings.map((c) => c.year));

/** El año cerrado en el que cae alguna de esas fechas (`AAAA-MM-DD`), o null. */
export function closedYearOf(closings: YearClosing[], ...dates: Array<string | null | undefined>): number | null {
  const closed = closedYears(closings);
  for (const d of dates) {
    const year = d ? +d.slice(0, 4) : NaN;
    if (closed.has(year)) return year;
  }
  return null;
}
