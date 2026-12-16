// El almacén de la app: el estado que ven las pantallas y la única puerta por la
// que se guardan cambios. Aquí vive lo común; cada tema tiene su módulo al lado
// (precios, equipos, registros, fiscal, derivados…) y `../store.ts` los reúne.

import { useSyncExternalStore } from "react";
import type { ZodError } from "zod";
import { todayIso } from "../../../shared/dates.ts";
import { firstIssue } from "../../../shared/schema.ts";
import { EMPTY_STATE, reduce, type AppInfo, type Backend, type BackupStatus, type Loaded, type Op } from "../backend.ts";
import { DEFAULT_CHOICE } from "../benchmark.ts";
import { browserBackend } from "../browser.ts";
import { makeDemo } from "../demo.ts";
import { type SyncIssue, type SyncProgress } from "../market.ts";
import { tauriBackend } from "../tauri.ts";

export const backend: Backend = "__TAURI_INTERNALS__" in window ? tauriBackend : browserBackend;

export type RangeKey = "1M" | "3M" | "6M" | "YTD" | "1A" | "3A" | "ALL";
export const RANGES: Array<[RangeKey, string]> = [
  ["1M", "1 M"],
  ["3M", "3 M"],
  ["6M", "6 M"],
  ["YTD", "Año"],
  ["1A", "1 A"],
  ["3A", "3 A"],
  ["ALL", "Todo"],
];

export type UpdateState = {
  /** idle: sin comprobar · current: comprobado, no hay nada · available: hay una · installing: descargándola. */
  status: "idle" | "checking" | "current" | "available" | "installing" | "error";
  version: string | null;
  notes: string;
  /** Porcentaje descargado mientras se instala. */
  progress: number;
  error: string | null;
  checkedAt: string | null;
  /** El aviso de esta versión se ha cerrado (sigue en Ajustes). */
  hidden: boolean;
};

export type S = {
  status: "loading" | "ready" | "error";
  error: string | null;
  loaded: Loaded;
  /** Cartera de ejemplo en memoria; mientras está activa no se guarda nada. */
  demo: Loaded | null;
  /** Cuentas elegidas; null = todas. */
  scope: string[] | null;
  range: RangeKey;
  /** Con qué se compara la rentabilidad: «idx:<índice>», «asset:<activo>» o «none» (ver `benchmark.ts`). */
  bench: string;
  syncing: boolean;
  /** Qué activo se está actualizando y cuántos van, mientras dura la descarga. */
  progress: SyncProgress | null;
  /** Versión nueva de la app: si la hay, y cómo va su descarga. */
  update: UpdateState;
  /** Animación de arranque: siempre la corta; los precios se actualizan detrás. «full» queda solo para probarla. */
  splash: { mode: "full" | "short"; phase: SplashPhase; from: number | null } | null;
  issues: SyncIssue[];
  info: AppInfo | null;
  /** Cómo están las copias de seguridad; null hasta que se pregunta. */
  backups: BackupStatus | null;
};

const saved = <T>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

export let s: S = {
  status: "loading",
  error: null,
  loaded: { state: EMPTY_STATE, meta: {} },
  demo: null,
  scope: null,
  range: saved<RangeKey>("numo.range", "1A"),
  bench: saved<string>("numo.indice", DEFAULT_CHOICE),
  syncing: false,
  progress: null,
  update: { status: "idle", version: null, notes: "", progress: 0, error: null, checkedAt: null, hidden: false },
  splash: null,
  issues: [],
  info: null,
  backups: null,
};
const listeners = new Set<() => void>();
export const set = (patch: Partial<S>) => {
  s = { ...s, ...patch };
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const getApp = () => s;
/** Sustituye lo cargado por lo que hay en disco (solo para la prueba de humo). */
export const setLoaded = (loaded: Loaded): void => set({ loaded });
export function useApp<T>(select: (state: S) => T): T {
  return useSyncExternalStore(subscribe, () => select(s));
}

export const current = () => s.demo ?? s.loaded;
/** true cuando lo que se ve es la cartera de ejemplo. */
export const isExample = (state: S = s) => state.demo != null || !backend.native;

/**
 * Identificador aleatorio (UUID v4). No se usa crypto.randomUUID porque solo
 * existe en contextos seguros y la app empaquetada se sirve desde tauri://.
 */
export function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0"));
  return `${h.slice(0, 4).join("")}-${h.slice(4, 6).join("")}-${h.slice(6, 8).join("")}-${h.slice(8, 10).join("")}-${h.slice(10).join("")}`;
}

/** load: cargando · enter: la app entra · data: se descubren los datos · done: terminada. */
export type SplashPhase = "load" | "enter" | "data" | "done";
export function setSplashPhase(phase: SplashPhase): void {
  if (s.splash && s.splash.phase !== phase) set({ splash: { ...s.splash, phase } });
}

/**
 * `field`: el campo del formulario al que se refiere el error, si es de uno.
 * `code`: errores que la pantalla trata de forma especial («closed»: la operación
 * cae en un ejercicio cerrado y hay que confirmar que se quiere cambiar).
 */
export type Result<T = void> = { ok: true; value: T } | { ok: false; error: string; field?: string; code?: "closed" };
export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (error: string, field?: string, code?: "closed"): Result<never> => ({ ok: false, error, field, code });
/** El primer error de una validación, con el campo en el que está. */
export const failIssue = (e: ZodError): Result<never> => {
  const at = e.issues[0]?.path[0];
  return fail(firstIssue(e), typeof at === "string" ? at : undefined);
};
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Todas las escrituras van en fila: una edición nunca se cruza con otra operación
// larga (una importación, restaurar una copia), que se hace entera dentro de la fila.
let queue: Promise<unknown> = Promise.resolve();
export function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

/** Guarda los cambios y, solo si se han guardado, actualiza lo que se ve. */
export function commit(ops: Op[], real = false): Promise<void> {
  if (!ops.length) return Promise.resolve();
  return exclusive(() => commitNow(ops, real));
}

/**
 * `commit` sin esperar turno: solo desde dentro de `exclusive`. Con `real`, va a
 * los datos de verdad aunque se esté viendo la cartera de ejemplo: lo que bajan las
 * actualizaciones de precios en segundo plano nunca acaba en ella.
 */
export async function commitNow(ops: Op[], real = false): Promise<void> {
  if (!ops.length) return;
  if (s.demo && !real) return set({ demo: reduce(s.demo, ops) });
  await backend.apply(ops);
  set({ loaded: reduce(s.loaded, ops) });
  // Lo que registra el usuario tiene que llegar pronto a la copia de la nube.
  if (ops.some((o) => !MARKET_OPS.has(o.op))) onChanged();
}

/** Cambios que no son del usuario: datos de mercado (que se vuelven a descargar) y ajustes. */
const MARKET_OPS = new Set<Op["op"]>(["prices", "delPrice", "splits", "fx", "meta"]);

/** Qué hacer cuando el usuario cambia alguno de sus registros (lo pone `cloud.ts`). */
let onChanged: () => void = () => {};
export const whenChanged = (fn: () => void): void => {
  onChanged = fn;
};

export async function attempt<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return ok(await fn());
  } catch (e) {
    return fail(`No se pudo guardar: ${message(e)}`);
  }
}

export function setScope(scope: string[] | null): void {
  set({ scope: scope && scope.length ? scope : null });
}
export function setRange(range: RangeKey): void {
  localStorage.setItem("numo.range", JSON.stringify(range));
  set({ range });
}

export function setDemo(on: boolean): void {
  set({ demo: on ? { state: makeDemo(todayIso()), meta: {} } : null, scope: null, issues: [] });
}
