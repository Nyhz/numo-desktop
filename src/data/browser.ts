import { todayIso } from "../../shared/dates.ts";
import type { AppState } from "../../shared/types.ts";
import type { Backend, Change } from "./backend.ts";
import { makeDemo } from "./demo.ts";

/**
 * Backend para abrir la interfaz en un navegador normal (`pnpm dev:web`).
 * Solo existe para diseñar y revisar pantallas: enseña la cartera de ejemplo,
 * no guarda nada y no tiene acceso a datos de mercado.
 */
/** Historial de mentira para revisar su pantalla: `window.__NUMO_CHANGES__`, si la prueba lo inyecta. */
const fakeChanges = (): Change[] => (window as unknown as { __NUMO_CHANGES__?: Change[] }).__NUMO_CHANGES__ ?? [];

export const browserBackend: Backend = {
  native: false,
  // Las pruebas automáticas pueden inyectar un estado concreto antes de cargar la página.
  load: async () => ({ state: (window as unknown as { __NUMO_STATE__?: AppState }).__NUMO_STATE__ ?? makeDemo(todayIso()), meta: {} }),
  apply: async () => {},
  changes: async ({ table, id, before, limit = 200 }) =>
    fakeChanges()
      .filter((c) => (!table || c.table === table) && (!id || c.id === id) && (before == null || c.seq < before))
      .sort((a, b) => b.seq - a.seq)
      .slice(0, limit),
  httpGet: async () => {
    throw new Error("La vista previa del navegador no tiene acceso a datos de mercado");
  },
  async saveFile(name, data) {
    const blob = new Blob([data as BlobPart]);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return name;
  },
  exportBackup: async () => null,
  info: async () => ({ version: "vista previa", dbPath: "(sin base de datos)", smoke: false }),
  // La vista previa no tiene base de datos ni acceso a carpetas.
  cloudPick: async () => null,
  cloudClaim: async () => {},
  // `?equipo=Nombre` simula que la carpeta de la nube la usa otro equipo; `?nube=perdida`, que ya no aparece.
  backupStatus: async () => {
    const other = new URLSearchParams(location.search).get("equipo");
    if (new URLSearchParams(location.search).get("nube") === "perdida") {
      const cloudError = "No se encuentra la carpeta de Numo en la nube (/nube/numo-app). Si la has movido, vuelve a elegirla en Ajustes → Copia en la nube.";
      return { localLast: todayIso(), localCount: 9, localError: null, cloudDir: "/nube/numo-app/copias", cloudLast: null, cloudCount: 0, cloudError, cloudMissing: true, cloudOwner: null };
    }
    return { localLast: null, localCount: 0, localError: null, cloudDir: other ? "/nube/numo-app/copias" : null, cloudLast: other ? todayIso() : null, cloudCount: other ? 3 : 0, cloudError: null, cloudMissing: false, cloudOwner: other ? { id: "otro", name: other, since: "2026-11-02" } : null };
  },
  archiveReport: async () => null,
  startupError: async () => null,
  backups: async () => [],
  backupPick: async () => null,
  restoreBackup: async () => {
    throw new Error("La vista previa del navegador no tiene copias que restaurar");
  },
  openReleases: async () => {},
  // Las pruebas de pantalla pueden simular una versión nueva con ?update=1.2.3.
  checkUpdate: async () => {
    const version = new URLSearchParams(location.search).get("update");
    return version ? { version, notes: "" } : null;
  },
  installUpdate: async (onProgress) => {
    for (let pct = 0; pct <= 100; pct += 20) {
      onProgress(pct);
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error("La vista previa del navegador no instala nada");
  },
};
