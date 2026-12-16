// Arranque de la app.

import { backend, message, set } from "./core.ts";
import { derive } from "./derived.ts";
import { refreshBackups } from "./cloud.ts";
import { sync } from "./prices.ts";
import { checkUpdate } from "./update.ts";

export async function boot(): Promise<void> {
  try {
    const problem = await backend.startupError();
    if (problem) return set({ status: "error", error: problem });
    const [info, loaded] = await Promise.all([backend.info(), backend.load()]);
    // La app entra enseguida con los precios que tiene. Si tocan precios nuevos (más de 6 horas),
    // se descargan detrás, como al pulsar «Actualizar precios» en el menú, que enseña el avance.
    const tl = derive(loaded.state, null).timeline;
    set({ status: "ready", info, loaded, splash: info.smoke ? null : { mode: "short", phase: "load", from: tl.n ? tl.total[tl.n - 1]! : null } });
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
