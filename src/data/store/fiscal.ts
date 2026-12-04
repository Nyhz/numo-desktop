// Lo fiscal que el usuario confirma: declaraciones de bienes en el extranjero
// presentadas y ejercicios cerrados.

import { useMemo } from "react";
import { closingDrift, closingFigures, closingId, type Drift } from "../../../shared/engine/closing.ts";
import { todayIso } from "../../../shared/dates.ts";
import { filingFrom, foreignStatus, pendingFilings, type ModelStatus } from "../../../shared/engine/foreign.ts";
import { buildYearReport } from "../../../shared/engine/reports.ts";
import type { AppState, ClosingFigures, ForeignFiling, YearClosing } from "../../../shared/types.ts";
import { attempt, commit, current, fail, newId, useApp, type Result } from "./core.ts";
import { derive } from "./derived.ts";

// ── Modelos 720 y 721 ──────────────────────────────────────────────────────

/** Si hay que presentar los modelos 720 y 721 de un ejercicio. Siempre con todas las cuentas. */
export function foreignOf(state: AppState, year: number, today = todayIso()): ModelStatus[] {
  const d = derive(state, null);
  const report = buildYearReport(d.ledger, state, d.timeline, null, year, today);
  const previous = buildYearReport(d.ledger, state, d.timeline, null, year - 1, today);
  return foreignStatus(year, today, report, previous, state.filings);
}

export function useForeign(year: number): ModelStatus[] {
  const state = useApp((x) => (x.demo ?? x.loaded).state);
  return useMemo(() => foreignOf(state, year), [state, year]);
}

/** Declaraciones del último ejercicio cerrado que hay que presentar y aún no constan: se avisa en el menú. */
export function useForeignPending(): ModelStatus[] {
  const state = useApp((x) => (x.demo ?? x.loaded).state);
  return useMemo(() => {
    const today = todayIso();
    return pendingFilings(foreignOf(state, +today.slice(0, 4) - 1, today));
  }, [state]);
}

/** El usuario confirma que presentó la declaración: se guarda y deja de avisarse. */
export function confirmFiling(status: ModelStatus, year: number): Promise<Result<ForeignFiling>> {
  if (current().state.filings.some((f) => f.model === status.model && f.year === year)) return Promise.resolve(fail("Ya consta como presentada"));
  const row: ForeignFiling = { ...filingFrom(status, year), id: newId(), createdAt: new Date().toISOString() };
  return attempt(async () => {
    await commit([{ op: "putFiling", row }]);
    return row;
  });
}
export const removeFiling = (id: string): Promise<Result> => attempt(() => commit([{ op: "delFiling", id }]));

// ── Cierre de ejercicios ───────────────────────────────────────────────────
// Cerrar un año guarda sus cifras fiscales tal como salen ese día. Desde entonces
// sus operaciones piden confirmación para cambiarse (ver `saveTx`) y, si aun así
// algo altera el año (una edición, una copia restaurada, una versión nueva del
// cálculo), Informes lo enseña con lo que había y lo que hay.

/** Las cifras de un ejercicio con lo que hay ahora. Siempre con todas las cuentas. */
export function figuresOf(state: AppState, year: number, today = todayIso()): ClosingFigures {
  const d = derive(state, null);
  return closingFigures(buildYearReport(d.ledger, state, d.timeline, null, year, today));
}

export type ClosingStatus = {
  closing: YearClosing | null;
  /** En qué se diferencia hoy de lo guardado al cerrar; null si coincide (o si no está cerrado). */
  drift: Drift | null;
  /** El año ya ha terminado y se puede cerrar. */
  finished: boolean;
};

export function closingOf(state: AppState, year: number, today = todayIso()): ClosingStatus {
  const closing = state.closings.find((c) => c.year === year) ?? null;
  return { closing, drift: closing ? closingDrift(closing.figures, figuresOf(state, year, today)) : null, finished: year < +today.slice(0, 4) };
}

export function useClosing(year: number): ClosingStatus {
  const state = useApp((x) => (x.demo ?? x.loaded).state);
  return useMemo(() => closingOf(state, year), [state, year]);
}

/** Ejercicios cerrados cuyas cifras ya no coinciden con las guardadas: se avisa en el menú. */
export function useDriftedYears(): number[] {
  const state = useApp((x) => (x.demo ?? x.loaded).state);
  return useMemo(() => state.closings.filter((c) => closingOf(state, c.year).drift).map((c) => c.year).sort(), [state]);
}

/**
 * Cierra el ejercicio con las cifras de ahora. Sobre uno ya cerrado, las
 * actualiza: es la forma de dar por buenas las cifras nuevas tras un cambio.
 */
export function closeYear(year: number): Promise<Result<YearClosing>> {
  const state = current().state;
  const today = todayIso();
  if (year >= +today.slice(0, 4)) return Promise.resolve(fail(`${year} no ha terminado: se podrá cerrar a partir del 1 de enero.`));
  const before = state.closings.find((c) => c.year === year);
  const now = new Date().toISOString();
  const row: YearClosing = { id: closingId(year), year, closedAt: now, figures: figuresOf(state, year, today), createdAt: before?.createdAt ?? now };
  return attempt(async () => {
    await commit([{ op: "putClosing", row }]);
    return row;
  });
}

/** Reabre el ejercicio: sus operaciones vuelven a cambiarse sin aviso y deja de vigilarse. */
export function reopenYear(year: number): Promise<Result> {
  const closing = current().state.closings.find((c) => c.year === year);
  if (!closing) return Promise.resolve(fail(`${year} no está cerrado`));
  return attempt(() => commit([{ op: "delClosing", id: closing.id }]));
}
