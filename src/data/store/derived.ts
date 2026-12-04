import { useMemo } from "react";
import { addMonths, todayIso } from "../../../shared/dates.ts";
import { fxHealth, needsAttention, parseFailure, priceHealth, type PriceHealth } from "../../../shared/engine/health.ts";
import { buildLedger, type Ledger } from "../../../shared/engine/ledger.ts";
import { buildPositions, buildTimeline, dailyReturns, indexOfDate, type Position, type Scope, type Timeline } from "../../../shared/engine/timeline.ts";
import type { Account, AppState, Asset } from "../../../shared/types.ts";
import { useApp, type RangeKey } from "./core.ts";

// ── Datos derivados ────────────────────────────────────────────────────────

export type Derived = {
  state: AppState;
  today: string;
  scope: Scope;
  ledger: Ledger;
  timeline: Timeline;
  returns: Float64Array;
  positions: Position[];
  accounts: Map<string, Account>;
  assets: Map<string, Asset>;
};

let ledgerCache: { state: AppState; ledger: Ledger } | null = null;
let derivedCache: { key: string; ledger: Ledger; value: Derived } | null = null;

/** Todo lo que se calcula a partir de los datos, recalculado solo cuando cambian. */
export function derive(state: AppState, scopeIds: string[] | null): Derived {
  const today = todayIso();
  if (ledgerCache?.state !== state) ledgerCache = { state, ledger: buildLedger(state) };
  const { ledger } = ledgerCache;
  const key = `${today}|${scopeIds ? [...scopeIds].sort().join(",") : "*"}`;
  if (derivedCache?.ledger === ledger && derivedCache.key === key) return derivedCache.value;
  const scope: Scope = scopeIds ? new Set(scopeIds) : null;
  const timeline = buildTimeline(ledger, state, scope, today);
  const value: Derived = {
    state,
    today,
    scope,
    ledger,
    timeline,
    returns: dailyReturns(timeline),
    positions: buildPositions(ledger, state, scope, today),
    accounts: new Map(state.accounts.map((a) => [a.id, a])),
    assets: new Map(state.assets.map((a) => [a.id, a])),
  };
  derivedCache = { key, ledger, value };
  return value;
}

/**
 * Los activos que se tienen hoy en alguna cuenta. Los demás están archivados: no
 * es un estado que se guarde ni que se gestione, sale de las operaciones. Un
 * activo se archiva solo al venderlo entero (o al darlo de alta sin comprarlo) y
 * vuelve solo al comprarlo; archivado conserva su historia, pero no se lista ni
 * se actualiza su precio.
 */
export const heldAssets = (state: AppState): Set<string> => new Set(derive(state, null).positions.map((p) => p.asset.id));

export function useHeld(): Set<string> {
  const state = useApp((x) => (x.demo ?? x.loaded).state);
  return useMemo(() => heldAssets(state), [state]);
}

/** Estado del precio de cada activo (de qué día es y si se está actualizando) y de las divisas. */
export function useHealth(): { byAsset: Map<string, PriceHealth>; attention: number; fxLate: number } {
  const loaded = useApp((x) => x.demo ?? x.loaded);
  return useMemo(() => {
    const today = todayIso();
    const { state, meta } = loaded;
    const byAsset = new Map<string, PriceHealth>();
    let attention = 0;
    const held = heldAssets(state);
    for (const a of state.assets) {
      const h = priceHealth(a, state.prices[a.id], meta[`fetched:asset:${a.id}`] || null, parseFailure(meta[`failed:asset:${a.id}`]), today);
      byAsset.set(a.id, h);
      // Lo archivado no se actualiza: que su precio envejezca no es un aviso.
      if (held.has(a.id) && needsAttention(h)) attention++;
    }
    const currencies = new Set([...state.assets.filter((a) => held.has(a.id)), ...state.accounts].map((x) => x.currency));
    currencies.delete("EUR");
    const fxLate = [...currencies].filter((c) => fxHealth(state.fx[c], today).late).length;
    return { byAsset, attention, fxLate };
  }, [loaded]);
}

/** Cuentas que son fondo de emergencia: cuentan para el patrimonio, pero no son cartera. */
export const reserveIds = (state: AppState): string[] => state.accounts.filter((a) => a.kind === "emergency").map((a) => a.id);

/**
 * Lo derivado para las pantallas de inversión (Resumen, Posiciones). Sin filtro
 * de cuentas, la cartera es todo menos el fondo de emergencia, que va aparte en
 * `reserve`; con cuentas elegidas a mano (`filtered`), justo esas y sin aparte.
 */
export function useInvested(): { d: Derived; reserve: Derived | null; filtered: boolean } {
  const state = useApp((x) => (x.demo ?? x.loaded).state);
  const scope = useApp((x) => x.scope);
  return useMemo(() => {
    const ids = reserveIds(state);
    const invested = ids.length ? state.accounts.filter((a) => !ids.includes(a.id)).map((a) => a.id) : null;
    // El orden importa: `derive` recuerda solo el último cálculo, y el de la cartera es el que más se repite.
    const reserve = scope == null && ids.length ? derive(state, ids) : null;
    return { d: derive(state, scope ?? invested), reserve, filtered: scope != null };
  }, [state, scope]);
}

export function useDerived(): Derived {
  const state = useApp((x) => (x.demo ?? x.loaded).state);
  const scope = useApp((x) => x.scope);
  return derive(state, scope);
}

/** Índice del día base del rango en la serie (-1 = desde el principio) y fecha de inicio. */
export function rangeBase(range: RangeKey, tl: Timeline, today: string): { from: number; fromDate: string | null } {
  let date: string | null;
  switch (range) {
    case "1M":
      date = addMonths(today, -1);
      break;
    case "3M":
      date = addMonths(today, -3);
      break;
    case "6M":
      date = addMonths(today, -6);
      break;
    case "YTD":
      date = `${+today.slice(0, 4) - 1}-12-31`;
      break;
    case "1A":
      date = addMonths(today, -12);
      break;
    case "3A":
      date = addMonths(today, -36);
      break;
    default:
      date = null;
  }
  if (!date || tl.n === 0) return { from: -1, fromDate: null };
  const from = indexOfDate(tl, date);
  return { from, fromDate: from < 0 ? null : date };
}
