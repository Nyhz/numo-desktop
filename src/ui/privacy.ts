import { useSyncExternalStore } from "react";
import { openDialog } from "./dialogs.ts";

// Modo privado: emborrona importes, saldos y unidades para poder enseñar la app
// sin enseñar cuánto hay. Es solo visual: marca <html data-private> y el CSS
// desenfoca lo que lleve la clase `.priv` (styles.css). Porcentajes, precios de
// mercado y fechas se siguen viendo. No toca los datos ni lo que se exporta.
// index.html lo aplica antes de pintar para que nada se vea al abrir.
//
// Con un patrón establecido, ponerlo no pide nada y quitarlo pide el patrón. Al
// tercer fallo seguido ya no se puede probar más: pasadas 24 horas el modo privado
// se quita solo y el patrón se borra (así un patrón olvidado nunca deja la app
// emborronada para siempre). Todo es de este equipo: no va en las copias.

const KEY = "numo.private";
const PATTERN = "numo.pattern";
const FAILS = "numo.pattern.fails";
const UNTIL = "numo.pattern.until";
/** Fallos seguidos que se permiten antes de bloquear. */
export const PATTERN_TRIES = 3;
const LOCK_MS = 24 * 3600_000;
/** Puntos mínimos de un patrón. */
export const PATTERN_MIN = 4;

const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export const isPrivate = (): boolean => document.documentElement.dataset.private != null;

function setPrivate(on: boolean): void {
  if (on) document.documentElement.dataset.private = "";
  else delete document.documentElement.dataset.private;
  localStorage.setItem(KEY, on ? "1" : "0");
  emit();
}

/**
 * Lo que hace el botón del ojo (y la tecla P). Sin patrón, la primera vez pide
 * crearlo y el modo se pone al terminar. Con patrón, ponerlo es inmediato y
 * quitarlo pide el patrón.
 */
export function togglePrivate(): void {
  if (!isPrivate()) {
    if (hasPattern()) setPrivate(true);
    else openDialog({ kind: "pattern", mode: "create", thenHide: true });
  } else if (hasPattern()) openDialog({ kind: "pattern", mode: "unlock" });
  else setPrivate(false);
}

// ── Patrón ──────────────────────────────────────────────────────────────────

type Stored = { salt: string; hash: string };

/** Hash de 53 bits (cyrb53). No es criptografía: el patrón es un freno a curiosos. */
function cyrb53(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
const digest = (salt: string, points: number[]) => {
  let h = `${salt}|${points.join("-")}`;
  for (let i = 0; i < 500; i++) h = cyrb53(`${salt}${h}`);
  return h;
};

function stored(): Stored | null {
  try {
    const v = JSON.parse(localStorage.getItem(PATTERN) ?? "null") as Stored | null;
    return v?.salt && v.hash ? v : null;
  } catch {
    return null;
  }
}

export const hasPattern = (): boolean => stored() != null;

export function savePattern(points: number[]): void {
  const salt = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
  localStorage.setItem(PATTERN, JSON.stringify({ salt, hash: digest(salt, points) }));
  localStorage.removeItem(FAILS);
  localStorage.removeItem(UNTIL);
  emit();
}

function clearPattern(): void {
  localStorage.removeItem(PATTERN);
  localStorage.removeItem(FAILS);
  localStorage.removeItem(UNTIL);
  emit();
}

/** Hasta cuándo está bloqueado (ms desde 1970), o null. */
export function lockedUntil(): number | null {
  const v = Number(localStorage.getItem(UNTIL));
  return v > 0 ? v : null;
}

/** Intentos que quedan antes de bloquear. */
export const triesLeft = (): number => Math.max(0, PATTERN_TRIES - Number(localStorage.getItem(FAILS) ?? 0));

/**
 * Comprueba un patrón dibujado. Un acierto pone a cero los fallos; el tercer fallo
 * seguido bloquea durante 24 horas.
 */
export function checkPattern(points: number[]): "ok" | "wrong" | "locked" {
  const s = stored();
  if (!s) return "ok";
  if (lockedUntil()) return "locked";
  if (digest(s.salt, points) === s.hash) {
    localStorage.removeItem(FAILS);
    return "ok";
  }
  const fails = Number(localStorage.getItem(FAILS) ?? 0) + 1;
  localStorage.setItem(FAILS, String(fails));
  if (fails >= PATTERN_TRIES) {
    localStorage.setItem(UNTIL, String(Date.now() + LOCK_MS));
    emit();
    return "locked";
  }
  return "wrong";
}

/** Quita el modo privado tras dibujar bien el patrón. */
export const unlockPrivate = (): void => setPrivate(false);
/** Pone el modo privado (al terminar de crear el patrón la primera vez). */
export const hidePrivate = (): void => setPrivate(true);
/** Borra el patrón (tras dibujarlo bien, desde Ajustes). */
export const removePattern = (): void => clearPattern();

/**
 * Si el bloqueo de 24 horas ya pasó: se quita el modo privado y se borra el patrón.
 * Se llama al abrir la app, al volver a la ventana y cada minuto.
 */
export function expirePatternLock(): void {
  const until = lockedUntil();
  if (until && Date.now() >= until) {
    clearPattern();
    setPrivate(false);
  }
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** true con el modo privado activo. Para lo que el CSS no alcanza: los `title`, que no se pueden emborronar. */
export const usePrivate = (): boolean => useSyncExternalStore(subscribe, isPrivate);
/** Si hay patrón y si está bloqueado, para Ajustes y el diálogo. */
export const usePattern = (): { set: boolean; until: number | null } => {
  const set = useSyncExternalStore(subscribe, hasPattern);
  const until = useSyncExternalStore(subscribe, lockedUntil);
  return { set, until };
};
