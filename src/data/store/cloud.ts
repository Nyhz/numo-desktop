import type { AppState } from "../../../shared/types.ts";
import type { BackupFile, BackupStatus } from "../backend.ts";
import { attempt, backend, commit, exclusive, fail, isExample, message, ok, s, set, whenChanged, type Result, type S } from "./core.ts";
import { syncSoon } from "./prices.ts";

// ── La carpeta de la nube y las copias ─────────────────────────────────────
// Numo se usa en un solo equipo a la vez. Sus datos están en la base de datos de
// ese equipo, y en una carpeta de la nube que elige el usuario queda una copia
// siempre al día: con ella basta para seguir en otro equipo. Las copias las hace
// el núcleo nativo; aquí se le pide que las ponga al día y se guarda cómo están,
// para avisar si dejan de hacerse o si la carpeta la usa ya otro equipo.

let copyTimer: ReturnType<typeof setTimeout> | undefined;
let lastBackupCheck = 0;

export const cloudFolder = (state: S = s): string | null => state.loaded.meta["cloud:dir"] || null;

/** Poco después de cada cambio (juntando los que van seguidos) la copia de la nube se pone al día. */
whenChanged(() => {
  if (!cloudFolder()) return;
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => void refreshBackups(true), 8000);
});

/** Pide el estado de las copias; con `run`, antes se hace la diaria si falta y se pone al día la de la nube. */
export async function refreshBackups(run: boolean): Promise<BackupStatus | null> {
  // En la vista previa web solo hay copias de mentira si se piden (`?equipo=…`, `?nube=perdida`).
  if (!backend.native && !["equipo", "nube"].some((k) => new URLSearchParams(location.search).has(k))) return null;
  if (s.info?.smoke) return null;
  lastBackupCheck = Date.now();
  try {
    const backups = await backend.backupStatus(run);
    set({ backups });
    return backups;
  } catch {
    return null;
  }
}

/** Al volver a la ventana, como mucho una vez cada diez minutos. */
export function backupOnFocus(): void {
  if (Date.now() - lastBackupCheck > 600_000) void refreshBackups(true);
}

/** Días que lleva sin hacerse una copia (`AAAA-MM-DD` de la última), o null si no hay ninguna. */
const daysSince = (date: string | null): number | null => (date ? Math.floor((Date.now() - Date.parse(`${date}T00:00:00Z`)) / 86_400_000) : null);

/** Qué va mal con las copias, en una frase, o null si están al día. */
export function backupProblem(b: BackupStatus | null): string | null {
  if (!b) return null;
  if (b.localError) return `No se pudo hacer la copia diaria: ${b.localError}`;
  if (b.cloudDir) {
    if (b.cloudError) return `La copia no llega a tu carpeta de la nube: ${b.cloudError}`;
    if (b.cloudOwner) return `Este equipo no está guardando copias en la nube: Numo se usa ahora en «${b.cloudOwner.name}».`;
    const days = daysSince(b.cloudLast);
    if (days != null && days > 3) return `La última copia en tu carpeta de la nube es de hace ${days} días.`;
  }
  const days = daysSince(b.localLast);
  if (days != null && days > 3) return `La última copia diaria es de hace ${days} días.`;
  return null;
}

/** true si aquí todavía no hay nada registrado: un equipo recién instalado. */
const isBlank = (state: AppState): boolean => !state.accounts.length && !state.assets.length && !state.txs.length && !state.properties.length && !state.goals.length;

/** La copia más reciente de la carpeta de la nube, si hay alguna. */
const newestCloudCopy = async (): Promise<BackupFile | undefined> => (await backend.backups()).find((b) => b.place === "cloud" && /^numo-\d{4}-\d{2}-\d{2}\.db$/.test(b.name));

/**
 * Elige la carpeta de la nube. Devuelve null si se cancela.
 *
 * En un equipo vacío, si la carpeta ya guarda copias, se restaura la más
 * reciente (`restored` es su nombre) y este equipo pasa a ser el que usa Numo:
 * es el cambio de ordenador. En uno con datos solo se empieza a copiar en ella,
 * salvo que la esté usando otro equipo: entonces lo decide el usuario (`takeOver`).
 */
export async function chooseCloudFolder(): Promise<Result<{ dir: string; restored: string | null } | null>> {
  if (isExample()) return fail("La cartera de ejemplo no se guarda en ninguna parte");
  try {
    const dir = await backend.cloudPick();
    if (!dir) return ok(null);
    await commit([{ op: "meta", key: "cloud:dir", value: dir }]);
    const restored = isBlank(s.loaded.state) ? await adoptNewest() : null;
    await refreshBackups(true);
    return ok({ dir, restored });
  } catch (e) {
    return fail(message(e));
  }
}

/** Restaura la copia más reciente de la nube y deja este equipo como el que usa Numo. Devuelve su nombre, o null si no hay ninguna. */
async function adoptNewest(): Promise<string | null> {
  const copy = await newestCloudCopy();
  if (!copy) return null;
  await exclusive(async () => {
    await backend.restoreBackup(copy.path);
    await backend.cloudClaim();
    set({ loaded: await backend.load() });
  });
  syncSoon();
  return copy.name;
}

/**
 * En un equipo vacío: trae los datos de la carpeta de la nube, que se elige si
 * aún no se había elegido. `restored` es null si en la carpeta no hay copias
 * (todavía: el servicio de nube puede no haberlas bajado).
 */
export async function bringFromCloud(): Promise<Result<{ restored: string | null } | null>> {
  if (!cloudFolder()) {
    const res = await chooseCloudFolder();
    return res.ok ? ok(res.value && { restored: res.value.restored }) : res;
  }
  try {
    const restored = await adoptNewest();
    await refreshBackups(true);
    return ok({ restored });
  } catch (e) {
    return fail(message(e));
  }
}

/**
 * Este equipo pasa a ser el que usa Numo. Con `restore`, antes trae la copia más
 * reciente de la nube (lo que hubiera aquí queda en una copia «antes de
 * restaurar») y la app se vuelve a abrir con ella; sin él, los datos de este
 * equipo pasan a ser los buenos y la copia de hoy del otro se aparta, no se pisa.
 */
export async function takeOver(restore: boolean): Promise<Result> {
  if (isExample()) return fail("Con la cartera de ejemplo no se cambia nada");
  try {
    clearTimeout(copyTimer);
    if (restore) {
      const copy = await newestCloudCopy();
      if (!copy) return fail("En la carpeta de la nube no hay ninguna copia que traer");
      await exclusive(async () => {
        await backend.restoreBackup(copy.path);
        await backend.cloudClaim();
      });
      location.reload();
      return ok(undefined);
    }
    await exclusive(() => backend.cloudClaim());
    await refreshBackups(false);
    return ok(undefined);
  } catch (e) {
    return fail(message(e));
  }
}

/** Deja de copiar en la carpeta de la nube. No borra nada: ni aquí ni en la carpeta. */
export const stopCloud = (): Promise<Result> =>
  attempt(async () => {
    await commit([{ op: "meta", key: "cloud:dir", value: "" }]);
    await refreshBackups(false);
  });

/** Sustituye los datos por los de una copia y vuelve a abrir la app con ellos. */
export async function restoreBackup(path: string): Promise<Result> {
  if (isExample()) return fail("Con la cartera de ejemplo no se restaura nada");
  try {
    clearTimeout(copyTimer);
    await exclusive(() => backend.restoreBackup(path));
    location.reload();
    return ok(undefined);
  } catch (e) {
    return fail(message(e));
  }
}
