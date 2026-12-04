import { X } from "lucide-react";
import { Children, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { eur, eurSigned, pctSigned, splitMoney } from "../lib/format.ts";
import { EASE, reducedMotion, useFlash, useTween } from "./motion.ts";

// ── Botones ────────────────────────────────────────────────────────────────

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** cta = acento (acción principal) · ink = sólido neutro · outline · ghost · danger */
  variant?: "cta" | "ink" | "outline" | "ghost" | "danger";
  size?: "md" | "sm";
};

const VARIANT: Record<NonNullable<BtnProps["variant"]>, string> = {
  cta: "bg-acc text-on-acc font-[650] hover:-translate-y-px shadow-[inset_0_1px_0_var(--cta-shine),0_6px_16px_-8px_var(--acc)]",
  ink: "bg-ink text-bg font-semibold hover:opacity-90",
  outline: "border border-line2 font-medium hover:bg-wash",
  ghost: "text-mute hover:text-ink",
  danger: "border border-line2 font-medium text-down hover:bg-wash",
};

export function Btn({ variant = "outline", size = "md", className = "", type = "button", ...rest }: BtnProps) {
  return (
    <button
      type={type}
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full whitespace-nowrap transition-[transform,background,color,opacity] duration-150 active:scale-[.97] disabled:pointer-events-none disabled:opacity-40 ${
        size === "sm" ? "px-2.5 py-1 text-[12px]" : "px-3.5 py-[7px] text-[12.5px]"
      } ${VARIANT[variant]} ${className}`}
      {...rest}
    />
  );
}

export function IconBtn({ label, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`inline-grid size-[30px] shrink-0 place-items-center rounded-full text-mute transition-colors hover:bg-wash hover:text-ink disabled:opacity-40 ${className}`}
      {...rest}
    />
  );
}

// ── Píldoras ───────────────────────────────────────────────────────────────

/** Grupo de píldoras para elegir una opción entre varias. */
export function Pills<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "md",
  bare = false,
}: {
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (v: T) => void;
  label: string;
  size?: "md" | "sm";
  /** Sin fondo de grupo (selector de periodo bajo el gráfico). */
  bare?: boolean;
}) {
  // La opción elegida la marca una pastilla que se desliza de una a otra. Se coloca
  // midiendo el botón activo, y se vuelve a medir si cambian las opciones o el ancho.
  const box = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);
  // La primera colocación no se anima: la pastilla aparece ya en su sitio.
  const placed = useRef(false);
  const key = options.map(([v, text]) => `${v}:${text}`).join("|");
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const on = el.querySelector<HTMLElement>('[aria-checked="true"]');
      setThumb((cur) => {
        // Sin ancho todavía (un diálogo que aún no se ha abierto): no hay pastilla que colocar.
        const next = on && on.offsetWidth > 0 ? { left: on.offsetLeft, width: on.offsetWidth } : null;
        return cur && next && cur.left === next.left && cur.width === next.width ? cur : next;
      });
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [value, key]);
  useEffect(() => {
    placed.current = thumb != null;
  }, [thumb]);
  return (
    <div ref={box} role="radiogroup" aria-label={label} className={`relative inline-flex gap-0.5 rounded-full ${bare ? "" : "bg-wash p-[3px]"}`}>
      {thumb && (
        <span
          aria-hidden
          className={`pointer-events-none absolute left-0 rounded-full bg-raised shadow-[var(--shadow-active)] ${bare ? "inset-y-0" : "inset-y-[3px]"}`}
          style={{ width: thumb.width, transform: `translateX(${thumb.left}px)`, transition: placed.current ? `transform .28s ${EASE}, width .28s ${EASE}` : "none" }}
        />
      )}
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={v === value}
          onClick={() => onChange(v)}
          className={`relative rounded-full font-medium whitespace-nowrap transition-[color,transform] duration-200 active:scale-[.96] ${
            size === "sm" ? "px-[11px] py-[3px] text-[12px]" : bare ? "px-3.5 py-1.5 text-[12.5px]" : "px-[13px] py-[5px] text-[12.5px]"
          } ${v === value ? "text-ink" : "text-mute hover:text-ink"}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** Coloca su contenido en la cabecera de la app, junto a la miga (subvistas de la pantalla). */
export function HeaderSlot({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useEffect(() => setTarget(document.getElementById("header-slot")), []);
  return target ? createPortal(children, target) : null;
}

// ── Tarjetas y secciones ───────────────────────────────────────────────────

export function Card({
  title,
  note,
  aside,
  children,
  className = "",
  pad = true,
  style,
}: {
  title?: ReactNode;
  /** Explicación breve junto al título. */
  note?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Sin relleno interior cuando el contenido son filas a sangre. */
  pad?: boolean;
  style?: CSSProperties;
}) {
  return (
    <section className={`card min-w-0 ${pad ? "px-5 py-[18px]" : ""} ${className}`} style={style}>
      {(title || aside) && (
        <div className={`flex flex-wrap items-baseline gap-x-4 gap-y-1 ${pad ? "mb-3.5" : "px-5 pt-4 pb-2"}`}>
          {title && <span className="wide font-semibold">{title}</span>}
          {note && <span className="text-[12px] text-mute">{note}</span>}
          {aside && <span className="ml-auto flex min-w-0 items-center gap-3 text-[12.5px] text-ink2">{aside}</span>}
        </div>
      )}
      {children}
    </section>
  );
}

/** Ancho mínimo de una cifra de la tira. */
const KPI_MIN = 180;

/**
 * Tira de cifras clave: una tarjeta con celdas separadas por líneas finas. Si no
 * caben todas en una fila, se reparten en filas iguales (6 → 3 + 3, 5 → 3 + 2):
 * nunca una sola en la última fila.
 */
export function Kpis({ children }: { children: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  const n = Math.max(1, Children.toArray(children).length);
  const [cols, setCols] = useState(n);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      const max = Math.max(1, Math.floor(el.clientWidth / KPI_MIN));
      const rows = Math.ceil(n / Math.min(n, max));
      setCols(Math.ceil(n / rows));
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, [n]);
  return (
    <section ref={box} className="card grid overflow-hidden" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {children}
    </section>
  );
}

export function Kpi({
  label,
  children,
  note,
  tone,
  priv = false,
  hint,
}: {
  label: string;
  children: ReactNode;
  note?: ReactNode;
  tone?: number | null;
  /** La cifra es un importe o unas unidades del usuario: el modo privado la emborrona. */
  priv?: boolean;
  /** Detalle que no cabe en la nota: aparece al pasar el cursor. */
  hint?: string;
}) {
  const color = tone == null || Math.abs(tone) < 0.005 ? undefined : tone > 0 ? "var(--up)" : "var(--down)";
  return (
    <div className="min-w-0 flex-[1_1_180px] px-5 py-4 shadow-[0_0_0_.5px_var(--line)]" title={hint}>
      <div className="text-[12px] text-mute">{label}</div>
      <div className={`mt-1 truncate text-[20px] font-[550] ${priv ? "priv" : ""}`} style={{ fontStretch: "106%", color }}>
        {children}
      </div>
      {note && <div className="mt-0.5 text-[11.5px] text-pretty text-mute">{note}</div>}
    </div>
  );
}

// ── Cifras ─────────────────────────────────────────────────────────────────

/**
 * Dato del usuario que el modo privado emborrona: importes, saldos y unidades
 * (ver src/ui/privacy.ts). Donde ya hay un elemento basta con ponerle la clase `priv`.
 */
export const Priv = ({ children }: { children: ReactNode }) => <span className="priv">{children}</span>;

/** Importe con los decimales y el «€» atenuados: manda la parte entera. */
export function Money({ value, signed = false, digits = 2, dim = "mute" }: { value: number; signed?: boolean; digits?: number; dim?: "mute" | "soft" }) {
  // Si el importe cambia (otro periodo, otras cuentas, precios nuevos), pasa del anterior al nuevo.
  const shown = useTween(value);
  const text = signed ? eurSigned(shown, digits) : eur(shown, digits);
  const cut = digits > 0 ? text.lastIndexOf(",") : -1;
  if (cut < 0) return <Priv>{text}</Priv>;
  return (
    <Priv>
      {text.slice(0, cut)}
      <span className={dim === "mute" ? "font-normal text-mute" : "font-normal opacity-60"}>{text.slice(cut)}</span>
    </Priv>
  );
}

/**
 * Cifra que pasa de su valor anterior al nuevo cuando cambia. `snap`: sigue al
 * dato sin retraso (mientras el cursor recorre un gráfico).
 */
export function Num({ value, format, snap }: { value: number; format: (v: number) => string; snap?: boolean }) {
  return <>{format(useTween(value, { snap }))}</>;
}

/** Envuelve un dato de mercado: al cambiar de valor destella un instante, en verde si sube y en rojo si baja. */
export function Flash({ value, children, className = "" }: { value: number | null | undefined; children: ReactNode; className?: string }) {
  const ref = useFlash<HTMLSpanElement>(value);
  return (
    <span ref={ref} className={`flash ${className}`}>
      {children}
    </span>
  );
}

/** La cifra grande que encabeza una pantalla, con los céntimos atenuados. */
export function BigMoney({ value, snap, className = "mt-0.5" }: { value: number; snap?: boolean; className?: string }) {
  const [whole, cents] = splitMoney(eur(useTween(value, { snap })));
  return (
    <div className={`priv text-[56px] leading-[1.05] font-medium tracking-[-0.02em] ${className}`} style={{ fontStretch: "108%" }}>
      {whole}
      <span className="text-mute">{cents}</span>
    </div>
  );
}

export const toneOf = (v: number | null | undefined, eps = 0.005): string => (v == null || Math.abs(v) < eps ? "var(--ink2)" : v > 0 ? "var(--up)" : "var(--down)");

/** Resultado con signo. El signo escrito es la señal; el color la refuerza. */
export function Delta({ value, ratio, className = "" }: { value?: number; ratio?: number | null; className?: string }) {
  const tone = value != null ? toneOf(value) : toneOf(ratio, 0.0005);
  return (
    <span className={`whitespace-nowrap ${className}`} style={{ color: tone }}>
      {value != null && <Priv>{eurSigned(value)}</Priv>}
      {value != null && ratio != null && " "}
      {ratio != null && <span className={value != null ? "text-[0.92em] opacity-80" : ""}>{pctSigned(ratio)}</span>}
    </span>
  );
}

export function Tag({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "warn" }) {
  return (
    <span className={`narrow inline-flex h-[19px] items-center rounded-full px-2 text-[11.5px] font-medium ${tone === "warn" ? "bg-wash2 text-acc" : "bg-wash text-ink2"}`}>
      {children}
    </span>
  );
}

export function Dot({ color, size = 6 }: { color: string; size?: number }) {
  return <span className="inline-block shrink-0 rounded-full" style={{ background: color, width: size, height: size }} />;
}

export function Swatch({ color }: { color: string }) {
  return <span className="inline-block size-2 shrink-0 rounded-[2px]" style={{ background: color }} />;
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="screen mx-auto flex max-w-md flex-col items-center py-24 text-center">
      <div className="wide text-[18px] font-semibold">{title}</div>
      {children && <p className="mt-2 text-pretty text-ink2">{children}</p>}
      {action && <div className="mt-6 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

// ── Formularios y diálogos ─────────────────────────────────────────────────

export function Field({ label, hint, error, children, className = "" }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1.5 flex items-baseline justify-between gap-2 text-[12px] whitespace-nowrap text-ink2">
        <span>{label}</span>
        {hint && <span className="min-w-0 truncate text-mute">{hint}</span>}
      </span>
      {children}
      {error && <span className="mt-1 block text-[12px] text-down">{error}</span>}
    </label>
  );
}

export const ErrorLine = ({ text }: { text: string | null }) =>
  text ? (
    <div role="alert" className="rounded-[10px] bg-wash2 px-3 py-2 text-[13px] text-down">
      {text}
    </div>
  ) : null;

/**
 * Marca en rojo y enfoca el campo `data-field={name}` del diálogo abierto: el que
 * tiene el error que se acaba de enseñar. La marca se va al escribir en él.
 */
export function flagField(name: string | undefined): void {
  if (!name) return;
  const el = document.querySelector<HTMLElement>(`dialog[open] [data-field="${name}"]`);
  if (!el) return;
  el.setAttribute("aria-invalid", "true");
  el.focus();
  const clear = () => {
    el.removeAttribute("aria-invalid");
    el.removeEventListener("input", clear);
    el.removeEventListener("change", clear);
  };
  el.addEventListener("input", clear);
  el.addEventListener("change", clear);
}

/**
 * Diálogo modal nativo: atrapa el foco sin código extra. Con cambios sin guardar,
 * ni Esc ni un clic fuera lo cierran a la primera: avisan, y solo el segundo
 * intento (o «Cancelar») descarta lo escrito.
 * `cleanKey`: al cambiar, lo que haya escrito pasa a ser el punto de partida
 * (tras «Guardar y añadir otra», el formulario vacío no tiene nada que perder).
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  width = 520,
  cleanKey,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  cleanKey?: unknown;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Si se ha escrito o elegido algo en un campo desde que se abrió (o desde `cleanKey`).
  const touched = useRef(false);
  const [warned, setWarned] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      // El navegador enfoca el primer control (el botón de cerrar); aquí interesa el primer campo.
      (el.querySelector<HTMLElement>("[data-autofocus]") ?? el.querySelector<HTMLElement>(".dialog-body input, .dialog-body select"))?.focus();
    }
    if (!open && el.open) el.close();
  }, [open]);
  useEffect(() => {
    touched.current = false;
    setWarned(false);
  }, [open, cleanKey]);
  // El aviso se retira solo: pasado un rato, cerrar vuelve a pedir dos intentos.
  useEffect(() => {
    if (!warned) return;
    const id = setTimeout(() => setWarned(false), 5000);
    return () => clearTimeout(id);
  }, [warned]);
  /** Cierre sin querer (Esc o clic fuera): con cambios, primero avisa. */
  const dismiss = () => {
    if (!touched.current || warned) return onClose();
    setWarned(true);
    // Un toque al diálogo, para que se vea que el intento de cerrar ha llegado.
    if (!reducedMotion()) ref.current?.animate([{ transform: "scale(1)" }, { transform: "scale(1.012)" }, { transform: "scale(1)" }], { duration: 220, easing: "ease-out" });
  };
  return (
    <dialog
      ref={ref}
      style={{ width }}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) dismiss();
      }}
    >
      {open && (
        <div className="flex max-h-[calc(100vh-64px)] flex-col">
          <header className="flex items-center justify-between px-5 pt-4 pb-3">
            <h2 className="wide text-[15px] font-semibold">{title}</h2>
            <IconBtn label="Cerrar" onClick={onClose}>
              <X size={16} />
            </IconBtn>
          </header>
          <div className="dialog-body min-h-0 flex-1 overflow-y-auto px-5 pb-4" onInput={() => (touched.current = true)} onChange={() => (touched.current = true)}>
            {children}
          </div>
          {warned && (
            <div role="status" className="flex items-center justify-between gap-3 border-t border-line bg-wash px-5 py-2 text-[12.5px] text-ink2">
              <span>
                <span className="font-[550] text-ink">Hay cambios sin guardar.</span> Pulsa Esc otra vez para descartarlos.
              </span>
              <button type="button" className="shrink-0 font-medium text-ink underline decoration-line2 underline-offset-2 hover:decoration-ink" onClick={() => setWarned(false)}>
                Seguir editando
              </button>
            </div>
          )}
          {footer && <footer className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>}
        </div>
      )}
    </dialog>
  );
}

// ── Avisos ─────────────────────────────────────────────────────────────────

type Toast = { id: number; text: string; tone: "ok" | "error"; action?: { label: string; run: () => void }; /** Se está yendo: sigue un instante en pantalla, desvaneciéndose. */ leaving?: boolean };
let toasts: Toast[] = [];
let nextId = 1;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function toast(text: string, opts: { tone?: "ok" | "error"; action?: Toast["action"] } = {}): void {
  const t: Toast = { id: nextId++, text, tone: opts.tone ?? "ok", action: opts.action };
  toasts = [...toasts.slice(-2), t];
  emit();
  setTimeout(() => dismiss(t.id), opts.action ? 8000 : t.tone === "error" ? 7000 : 3200);
}
const drop = (id: number) => {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
};
const dismiss = (id: number) => {
  if (reducedMotion() || !toasts.some((t) => t.id === id && !t.leaving)) return drop(id);
  toasts = toasts.map((t) => (t.id === id ? { ...t, leaving: true } : t));
  emit();
  setTimeout(() => drop(id), 180);
};

export function Toaster() {
  const list = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
    () => toasts,
  );
  return (
    <div className="pointer-events-none fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-2" aria-live="polite">
      {list.map((t) => (
        <div
          key={t.id}
          className={`toast flex items-center gap-3 rounded-full border border-line2 bg-raised py-2 pr-2 pl-4 text-[13px] ${t.leaving ? "leaving" : "pointer-events-auto"}`}
          style={{ boxShadow: "var(--shadow-pop)" }}
        >
          {t.tone === "error" && <span className="size-1.5 rounded-full bg-down" />}
          <span>{t.text}</span>
          {t.action && (
            <button
              type="button"
              className="rounded-full px-2 py-0.5 font-semibold text-acc hover:opacity-80"
              onClick={() => {
                t.action!.run();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button type="button" aria-label="Cerrar aviso" className="rounded-full p-1 text-mute hover:text-ink" onClick={() => dismiss(t.id)}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
