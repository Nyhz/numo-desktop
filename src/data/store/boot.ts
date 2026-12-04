// Arranque de la app.

import { dueAssets } from "../market.ts";
import { backend, message, set } from "./core.ts";
import { derive, heldAssets } from "./derived.ts";
import { refreshBackups } from "./cloud.ts";
import { sync } from "./prices.ts";
import { checkUpdate } from "./update.ts";

export async function boot(): Promise<void> {
  try {
    const problem = await backend.startupError();
    if (problem) return set({ status: "error", error: problem });
    const [info, loaded] = await Promise.all([backend.info(), backend.load()]);
    // Con precios por actualizar, la carga se enseña entera; si la app se abrió hace poco, en corto.
    const visible = !info.smoke;
    const stale = backend.native && dueAssets(loaded.state, loaded.meta, false, heldAssets(loaded.state)).length > 0;
    const tl = derive(loaded.state, null).timeline;
    set({ status: "ready", info, loaded, splash: visible ? { mode: stale ? "full" : "short", phase: "load", from: tl.n ? tl.total[tl.n - 1]! : null } : null });
    if (!info.smoke) {
      void sync(false);
      // La copia de hoy, si falta, y si la carpeta de la nube la usa ya otro equipo.
      void refreshBackups(true);
      void checkUpdate();
    }
  } catch (e) {
    set({ status: "error", error: message(e) });
  }
}
