import { LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { dateShort } from "../lib/format.ts";
import { closeDialog } from "../ui/dialogs.ts";
import { Btn, Dialog, toast } from "../ui/kit.tsx";
import { reducedMotion } from "../ui/motion.ts";
import { checkPattern, hidePrivate, PATTERN_MIN, PATTERN_TRIES, removePattern, savePattern, triesLeft, unlockPrivate, usePattern } from "../ui/privacy.ts";

// ── La cuadrícula ──────────────────────────────────────────────────────────

const SIZE = 228;
const CELL = SIZE / 3;
const HIT = 26;
const at = (i: number) => ({ x: CELL / 2 + (i % 3) * CELL, y: CELL / 2 + Math.floor(i / 3) * CELL });

/** idle: dibujando · ok: acierto (verde, ondas y marca) · error: fallo (rojo y temblor). */
export type PadTone = "idle" | "ok" | "error";

/**
 * Patrón de 3 × 3 que se dibuja arrastrando, con el ratón o el dedo. Pasar por
 * encima de un punto lo une; saltarse el del medio también lo une, como en los
 * móviles. Al soltar entrega los puntos en orden.
 */
function PatternPad({ tone, disabled, onStart, onDone }: { tone: PadTone; disabled?: boolean; onStart?: () => void; onDone: (points: number[]) => void }) {
  const [path, setPath] = useState<number[]>([]);
  const [tip, setTip] = useState<{ x: number; y: number } | null>(null);
  const drawing = useRef(false);
  const box = useRef<SVGSVGElement>(null);

  // Al volver a «idle» tras un acierto o un fallo, la cuadrícula se vacía.
  useEffect(() => {
    if (tone === "idle" && !drawing.current) setPath([]);
  }, [tone]);

  const local = (e: PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * SIZE, y: ((e.clientY - r.top) / r.height) * SIZE };
  };
  const reach = (p: { x: number; y: number }, cur: number[]): number[] => {
    for (let i = 0; i < 9; i++) {
      if (cur.includes(i)) continue;
      const d = at(i);
      if (Math.hypot(d.x - p.x, d.y - p.y) > HIT) continue;
      const last = cur[cur.length - 1];
      // Del 0 al 2 se pasa por el 1: si no estaba, entra antes.
      if (last != null && (last + i) % 2 === 0) {
        const mid = (last + i) / 2;
        const a = at(last);
        if (Math.abs((a.x + d.x) / 2 - at(mid).x) < 1 && Math.abs((a.y + d.y) / 2 - at(mid).y) < 1 && !cur.includes(mid)) return [...cur, mid, i];
      }
      return [...cur, i];
    }
    return cur;
  };

  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (disabled || tone !== "idle") return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    onStart?.();
    const p = local(e);
    setTip(p);
    setPath(reach(p, []));
  };
  const move = (e: PointerEvent<SVGSVGElement>) => {
    if (!drawing.current) return;
    const p = local(e);
    setTip(p);
    setPath((cur) => reach(p, cur));
  };
  const up = () => {
    if (!drawing.current) return;
    drawing.current = false;
    setTip(null);
    if (path.length) onDone(path);
  };

  const color = tone === "ok" ? "var(--up)" : tone === "error" ? "var(--down)" : "var(--acc)";
  const line = path.map((i) => `${at(i).x},${at(i).y}`).join(" ");
  const last = path.length ? at(path[path.length - 1]!) : null;

  return (
    <div className={`pattern relative ${tone === "error" ? "pattern-shake" : ""} ${tone === "ok" ? "pattern-ok" : ""}`} style={{ color }}>
      <svg
        ref={box}
        width={SIZE}
        height={SIZE}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        role="img"
        aria-label="Cuadrícula del patrón: arrastra para unir los puntos"
        className={`block touch-none select-none ${disabled ? "opacity-40" : "cursor-pointer"}`}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        {path.length > 1 && <polyline points={line} fill="none" stroke="currentColor" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" opacity={0.85} className="pattern-line" />}
        {last && tip && <line x1={last.x} y1={last.y} x2={tip.x} y2={tip.y} stroke="currentColor" strokeWidth={5} strokeLinecap="round" opacity={0.35} />}
        {Array.from({ length: 9 }, (_, i) => {
          const d = at(i);
          const k = path.indexOf(i);
          const on = k >= 0;
          return (
            <g key={i} style={{ "--k": k } as CSSProperties}>
              {/* Onda del acierto: sale de cada punto, uno tras otro, en el orden del trazo. */}
              {on && tone === "ok" && <circle cx={d.x} cy={d.y} r={21} fill="none" stroke="currentColor" strokeWidth={2} className="pattern-wave" />}
              <circle cx={d.x} cy={d.y} r={21} fill="none" stroke={on ? "currentColor" : "var(--line2)"} strokeWidth={on ? 2.5 : 2} className={on ? "pattern-ring" : ""} />
              <circle cx={d.x} cy={d.y} r={on ? 6.5 : 4} fill={on ? "currentColor" : "var(--mute)"} className={on ? "pattern-dot" : ""} />
            </g>
          );
        })}
      </svg>
      {tone === "ok" && (
        <svg viewBox="0 0 52 52" className="pattern-check pointer-events-none absolute inset-0 m-auto size-[76px]" aria-hidden>
          <circle cx="26" cy="26" r="24" fill="var(--card)" stroke="currentColor" strokeWidth="2.5" />
          <path d="M15 27l7 7 15-16" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </div>
  );
}

// ── El diálogo ─────────────────────────────────────────────────────────────

type Step = "check" | "draw" | "repeat";
const OK_MS = 1100;
const ERROR_MS = 900;

/**
 * Crear, comprobar, cambiar o borrar el patrón del modo privado.
 * create: dibujar y repetir · unlock: comprobar y quitar el modo · change:
 * comprobar, dibujar y repetir · remove: comprobar y borrar.
 */
export function PatternDialog({ mode, thenHide }: { mode: "create" | "unlock" | "change" | "remove"; thenHide?: boolean }) {
  const { until } = usePattern();
  const [step, setStep] = useState<Step>(mode === "create" ? "draw" : "check");
  const [first, setFirst] = useState<number[] | null>(null);
  const [tone, setTone] = useState<PadTone>("idle");
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const later = (ms: number, fn: () => void) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(fn, reducedMotion() ? Math.min(ms, 250) : ms);
  };
  const fail = (text: string, then?: () => void) => {
    setTone("error");
    setNote({ text, bad: true });
    later(ERROR_MS, () => {
      setTone("idle");
      then?.();
    });
  };
  const succeed = (then: () => void) => {
    setTone("ok");
    later(OK_MS, then);
  };

  const done = (points: number[]) => {
    if (step === "check") {
      const res = checkPattern(points);
      if (res === "ok")
        return succeed(() => {
          if (mode === "unlock") {
            unlockPrivate();
            closeDialog();
          } else if (mode === "remove") {
            removePattern();
            toast("Patrón borrado: el modo privado se puede quitar sin él");
            closeDialog();
          } else {
            setTone("idle");
            setNote(null);
            setStep("draw");
          }
        });
      if (res === "locked") return fail("Demasiados intentos");
      const left = triesLeft();
      return fail(`No es ese patrón · ${left === 1 ? "queda 1 intento" : `quedan ${left} intentos`}`);
    }
    if (step === "draw") {
      if (points.length < PATTERN_MIN) return fail(`Une al menos ${PATTERN_MIN} puntos`);
      setFirst(points);
      setNote(null);
      return setStep("repeat");
    }
    if (points.join() !== first!.join()) return fail("No coincide. Vuelve a dibujarlo desde el principio", () => {
      setFirst(null);
      setStep("draw");
    });
    savePattern(points);
    succeed(() => {
      if (thenHide) hidePrivate();
      toast(mode === "change" ? "Patrón cambiado" : "Patrón guardado");
      closeDialog();
    });
  };
  const locked = until != null && step === "check";
  const titles: Record<Step, string> = {
    check: mode === "unlock" ? "Quitar el modo privado" : mode === "remove" ? "Borrar el patrón" : "Cambiar el patrón",
    draw: mode === "change" ? "Dibuja el patrón nuevo" : "Crea un patrón",
    repeat: "Repítelo",
  };
  const subs: Record<Step, string> = {
    check: mode === "unlock" ? "Dibuja tu patrón para ver las cifras." : "Antes, dibuja el patrón actual.",
    draw: `Hará falta para quitar el modo privado. Une al menos ${PATTERN_MIN} puntos.`,
    repeat: "Dibuja el mismo patrón otra vez para confirmarlo.",
  };

  return (
    <Dialog open onClose={closeDialog} title={titles[step]} width={380} footer={<Btn onClick={closeDialog}>Cancelar</Btn>}>
      <div className="flex flex-col items-center gap-1.5 pb-1 text-center">
        <span className="mb-1 grid size-[34px] place-items-center rounded-full bg-wash text-ink2">
          <LockKeyhole size={16} />
        </span>
        <p className="min-h-[38px] text-[12.5px] text-pretty text-ink2">
          {locked
            ? `Has fallado ${PATTERN_TRIES} veces. El modo privado se quitará solo el ${dateShort(new Date(until).toISOString().slice(0, 10))} a las ${new Date(until).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}, y el patrón se borrará.`
            : subs[step]}
        </p>
        <div className="my-2">
          <PatternPad key={step} tone={tone} disabled={locked} onStart={() => setNote(null)} onDone={done} />
        </div>
        <span className={`min-h-[18px] text-[12px] ${note?.bad ? "text-down" : "text-mute"}`} role="status">
          {note?.text ?? (step === "repeat" ? `${first?.length ?? 0} puntos` : "")}
        </span>
      </div>
    </Dialog>
  );
}
