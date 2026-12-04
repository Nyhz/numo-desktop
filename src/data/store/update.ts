import { backend, message, s, set } from "./core.ts";

// ── Actualización de la app ────────────────────────────────────────────────
// La app pregunta a GitHub si hay una versión más nueva: al abrir, al volver a la
// ventana (como mucho cada seis horas) y cuando se pide en Ajustes. Instalarla es
// siempre decisión del usuario: se descarga, se comprueba su firma y la app se reinicia.

const UPDATE_EVERY_MS = 6 * 3600_000;

/** Busca una versión nueva. Con `manual`, un fallo se enseña; si no, se calla (puede no haber red). */
export async function checkUpdate(manual = false): Promise<void> {
  if (s.update.status === "checking" || s.update.status === "installing") return;
  const before = s.update;
  set({ update: { ...before, status: "checking", error: null } });
  const checkedAt = new Date().toISOString();
  try {
    const found = await backend.checkUpdate();
    if (found) set({ update: { ...before, status: "available", version: found.version, notes: found.notes, error: null, checkedAt, hidden: before.hidden && before.version === found.version } });
    else set({ update: { ...before, status: "current", version: null, notes: "", error: null, checkedAt } });
  } catch (e) {
    set({ update: manual ? { ...before, status: "error", error: message(e), checkedAt } : { ...before, status: before.status === "checking" ? "idle" : before.status } });
  }
}

/** Al volver a la ventana se vuelve a mirar, si la última vez fue hace rato. */
export function updateOnFocus(): void {
  const last = s.update.checkedAt ? Date.parse(s.update.checkedAt) : 0;
  if (!s.info?.smoke && Date.now() - last > UPDATE_EVERY_MS) void checkUpdate();
}

/** Descarga e instala la versión nueva. Si todo va bien la app se reinicia y esto no vuelve. */
export async function installUpdate(): Promise<void> {
  if (s.update.status !== "available" && s.update.status !== "error") return;
  const target = s.update;
  set({ update: { ...target, status: "installing", progress: 0, error: null, hidden: false } });
  try {
    await backend.installUpdate((progress) => set({ update: { ...s.update, progress } }));
  } catch (e) {
    set({ update: { ...target, status: "error", error: message(e), hidden: false } });
  }
}

export const hideUpdate = (): void => set({ update: { ...s.update, hidden: true } });
