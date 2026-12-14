import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Asset } from "../../shared/types.ts";
import { BENCHMARKS } from "../data/benchmark.ts";
import { usePresence } from "../ui/motion.ts";
import { kindLabel } from "./common.tsx";

// Con qué se compara la rentabilidad (Resumen, modo «Rentabilidad»): el nombre del
// índice en la leyenda del gráfico es un desplegable. Se puede elegir un índice de
// la lista, uno de los activos que se tienen, o no comparar con nada.

export function BenchPicker({
  value,
  label,
  assets,
  onPick,
}: {
  /** Lo elegido: «idx:<índice>», «asset:<activo>» o «none». */
  value: string;
  /** Su nombre; null si no se compara con nada. */
  label: string | null;
  /** Los activos que se ofrecen: los que se tienen en cartera. */
  assets: Asset[];
  onPick: (choice: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  const menu = usePresence(open);

  const item = (choice: string, name: ReactNode, note?: string) => {
    const on = choice === value;
    return (
      <button
        key={choice}
        type="button"
        role="menuitemradio"
        aria-checked={on}
        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-wash ${on ? "bg-wash font-semibold" : ""}`}
        onClick={() => {
          setOpen(false);
          if (!on) onPick(choice);
        }}
      >
        <span className="min-w-0 flex-1 truncate text-ink">{name}</span>
        {note && <span className="text-[11.5px] font-normal text-mute">{note}</span>}
        {on && <Check size={13} className="shrink-0 text-acc" />}
      </button>
    );
  };
  const heading = (text: string) => <div className="px-2.5 pt-2 pb-1 text-[11px] tracking-[0.04em] text-mute uppercase">{text}</div>;

  return (
    <div ref={box} className="relative -mx-1.5 min-w-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Elegir con qué se compara la rentabilidad"
        className={`flex max-w-full items-center gap-1 rounded-md px-1.5 py-px text-left transition-colors hover:bg-wash hover:text-ink ${open ? "bg-wash text-ink" : ""}`}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="truncate">{label ?? "Sin comparar"}</span>
        <ChevronDown size={11} className={`shrink-0 text-mute transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
      </button>
      {menu.mounted && (
        <div role="menu" className={`pop absolute right-0 z-30 mt-1.5 max-h-[min(440px,60vh)] w-64 overflow-y-auto rounded-xl border border-line2 bg-raised p-1 text-[12.5px] ${menu.leaving ? "leaving" : ""}`} style={{ boxShadow: "var(--shadow-pop)" }}>
          {heading("Índices")}
          {BENCHMARKS.map((b) => item(`idx:${b.id}`, b.label))}
          {assets.length > 0 && heading("Tus activos")}
          {assets.map((a) => item(`asset:${a.id}`, a.name, kindLabel(a.kind)))}
          <div className="mx-1.5 my-1 border-t border-line2" />
          {item("none", "Sin comparar")}
        </div>
      )}
    </div>
  );
}
