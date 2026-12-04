// Datos de mercado: precios, tipos de cambio, el índice de referencia y las
// claves de los servicios que los dan.

import { useMemo } from "react";
import { todayIso } from "../../../shared/dates.ts";
import type { AppState, Point } from "../../../shared/types.ts";
import { type Op } from "../backend.ts";
import { BENCH_KEY, exampleBenchmark, parseBenchmark, syncBenchmark } from "../benchmark.ts";
import { fxOn, indexaStatus, syncMarket } from "../market.ts";
import { backend, commit, current, fail, isExample, message, ok, s, set, useApp, type Result } from "./core.ts";
import { heldAssets } from "./derived.ts";

let running: Promise<void> | null = null;

/**
 * Actualiza precios y tipos de cambio. Nunca hay dos actualizaciones a la vez:
 * si ya hay una en marcha se espera a que termine (y, si se pidió forzada, se
 * lanza otra después para no quedarse con datos a medias).
 */
export function sync(force: boolean): Promise<void> {
  if (isExample()) return Promise.resolve();
  if (running) return force ? running.then(() => sync(true)) : running;
  running = doSync(force).finally(() => {
    running = null;
    if (rerun) {
      rerun = false;
      void sync(false);
    }
  });
  return running;
}
let rerun = false;

/** Activos cuyo origen de precios ha cambiado (o que ya no existen) entre dos estados. */
function changedAssets(before: AppState, after: AppState): Set<string> {
  const now = new Map(after.assets.map((a) => [a.id, a]));
  const out = new Set<string>();
  for (const a of before.assets) {
    const b = now.get(a.id);
    if (!b || b.priceSource !== a.priceSource || b.symbol !== a.symbol || b.isin !== a.isin || b.currency !== a.currency) out.add(a.id);
  }
  return out;
}
const touches = (o: Op, ids: Set<string>): boolean =>
  ((o.op === "prices" || o.op === "splits" || o.op === "delPrice") && ids.has(o.assetId)) || (o.op === "meta" && [...ids].some((id) => o.key.endsWith(`:asset:${id}`) || o.key.endsWith(`:${id}`)));

async function doSync(force: boolean): Promise<void> {
  set({ syncing: true });
  try {
    const { state, meta } = s.loaded;
    const { ops, issues } = await syncMarket(state, meta, backend.httpGet, force, (progress) => set({ progress }), heldAssets(state));
    // Un activo corregido (o borrado) mientras se descargaba: lo bajado es del código
    // viejo. Se descarta y, al terminar, se vuelve a actualizar.
    const changed = changedAssets(state, s.loaded.state);
    const kept = changed.size ? ops.filter((o) => !touches(o, changed)) : ops;
    await commit(kept, true);
    set({ issues });
    if (changed.size) rerun = true;
  } catch (e) {
    set({ issues: [{ what: "Datos de mercado", message: message(e) }] });
  } finally {
    set({ syncing: false, progress: null });
  }
}

/** Actualización en segundo plano tras un cambio; no se lanza en la prueba de humo. */
export const syncSoon = () => {
  if (!s.info?.smoke) void sync(false);
};

/** Tipo de cambio del BCE para rellenar el formulario; lo guarda si hubo que descargarlo. */
export async function ecbRate(currency: string, date: string): Promise<{ rate: number; date: string } | null> {
  const hit = await fxOn(current().state, isExample() ? null : backend.httpGet, currency, date);
  if (!hit) return null;
  if (hit.ops.length) await commit(hit.ops).catch(() => {});
  return { rate: hit.rate, date: hit.date };
}

// ── Índice de referencia ───────────────────────────────────────────────────
// Sus cierres van en `meta` (no son precios de un activo) y se
// bajan en segundo plano cuando el gráfico los pide, como mucho una vez al día.

let benching = false;
let benchFailedAt = 0;

/** Descarga el índice si falta o es de otro día. No avisa de nada: si falla, el gráfico sale sin él. */
export function ensureBenchmark(): void {
  const { state, meta } = s.loaded;
  // Tras un fallo (sin red, la bolsa caída) no se insiste hasta pasados diez minutos.
  if (isExample() || benching || s.info?.smoke || !state.txs.length || Date.now() - benchFailedAt < 600_000) return;
  const today = todayIso();
  const first = state.txs.reduce((m, t) => (t.date < m ? t.date : m), today);
  benching = true;
  syncBenchmark(meta, backend.httpGet, first, today)
    .then(commit)
    .catch(() => {
      benchFailedAt = Date.now();
    })
    .finally(() => {
      benching = false;
    });
}

/**
 * Cierres del índice para un gráfico que empieza en `from`, o null si (todavía) no
 * los hay. En la cartera de ejemplo son inventados y no se guardan en ningún sitio.
 */
export function useBenchmark(from: string | null): Point[] | null {
  const example = useApp((x) => isExample(x));
  const raw = useApp((x) => x.loaded.meta[BENCH_KEY]);
  return useMemo(() => (!from ? null : example ? exampleBenchmark(from, todayIso()) : (parseBenchmark(raw)?.points ?? null)), [example, raw, from]);
}

// ── Conexiones (claves de servicios) ───────────────────────────────────────

export type Service = "indexa";
const serviceStatus = (_name: Service) => indexaStatus(backend.httpGet);

/** Estado de una conexión ya guardada, preguntando al servicio. */
export const connectionStatus = (name: Service): Promise<Result<string>> =>
  serviceStatus(name).then(ok, (e) => fail(/40[13]/.test(message(e)) ? "El servicio rechaza la clave" : message(e)));

/**
 * Guarda (o quita, con cadena vacía) la clave de un servicio. Se comprueba al
 * guardar y, si no vale, no se conserva. La clave no se queda en la interfaz:
 * el núcleo nativo la añade a cada petición.
 */
export async function saveSecret(name: Service, value: string): Promise<Result<string>> {
  if (isExample()) return fail("La cartera de ejemplo no guarda claves");
  const put = async (v: string) => {
    await backend.apply([{ op: "meta", key: `secret:${name}`, value: v }]);
    set({ loaded: { ...s.loaded, meta: { ...s.loaded.meta, [`connected:${name}`]: v ? "1" : "" } } });
  };
  try {
    await put(value.trim());
    if (!value.trim()) return ok("");
    const status = await serviceStatus(name);
    syncSoon();
    return ok(status);
  } catch (e) {
    // Solo se descarta si el servicio la rechaza. Sin conexión se queda guardada.
    if (/40[13]/.test(message(e))) {
      await put("").catch(() => {});
      return fail("El servicio rechaza esa clave; no se ha guardado");
    }
    return ok(`Guardada, pero no se ha podido comprobar ahora (${message(e)}). Se usará en la próxima actualización.`);
  }
}
