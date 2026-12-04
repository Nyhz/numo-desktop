import { useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import type { Allocation, Plan, PlanBucket } from "../../shared/engine/plan.ts";
import type { Goal } from "../../shared/types.ts";
import { eur, pctOf } from "../lib/format.ts";
import { barScale, scaleTicks } from "./plan-math.ts";

// Visualización de la pantalla Plan: una barra por bloque sobre una escala común.
// HTML/CSS con medidas en porcentajes; las cifras llegan del motor (`shared/engine/plan.ts`).

const pp = (v: number) => pctOf(v);
/** Objetivo tal como se escribió: 35 %, 12,5 %. */
const target = (v: number) => pctOf(v);
const pos = (v: number) => `${Math.max(0, v)}%`;

export const NO_BLOCK = "__none";
export const bucketKey = (b: PlanBucket): string => b.goal?.id ?? NO_BLOCK;

/** Lo que está bajo el cursor: un bloque y, si viene de la tabla o de un tramo, un activo. */
export type PlanHot = { block: string; asset?: string } | null;

const COLS = "minmax(0,170px) minmax(0,1fr) 176px";
/**
 * Rayado diagonal de lo que sobra. Las rayas son el gris medio del tema
 * multiplicado sobre la barra: oscurecen el tramo igual en oscuro que en claro
 * sin escribir ningún color fijo.
 */
const hatch = (gap: number) => `repeating-linear-gradient(135deg, color-mix(in oklab, var(--mute) 80%, transparent) 0 2px, transparent 2px ${gap}px)`;

// ── Tooltip ────────────────────────────────────────────────────────────────

type TipAt = { x: number; y: number; w: number };

/** Dónde está el cursor dentro de `box` (que ha de ser `relative`). */
const tipAt = (e: MouseEvent, box: RefObject<HTMLElement | null>): TipAt | null => {
  const r = box.current?.getBoundingClientRect();
  return r ? { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width } : null;
};

/** Tarjeta que sigue al cursor, encima de él; en la mitad derecha se abre hacia la izquierda. */
function Tip({ at, title, sub, rows }: { at: TipAt; title: ReactNode; sub?: ReactNode; rows: Array<[string, ReactNode]> }) {
  return (
    <div
      className="pointer-events-none absolute z-20 min-w-[190px] animate-[fade-in_.14s_ease-out] rounded-xl border border-line2 bg-raised px-3 py-2.5 text-[12px]"
      style={{ left: at.x, top: at.y, transform: `translate(${at.x < at.w * 0.6 ? "12px" : "calc(-100% - 12px)"}, calc(-100% - 10px))`, boxShadow: "var(--shadow-pop)" }}
    >
      <div className="font-semibold text-ink">{title}</div>
      {sub && <div className="mb-1.5 text-mute">{sub}</div>}
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-center gap-2 py-[1.5px]">
          <span className="flex-1 text-ink2">{label}</span>
          <span className="pl-3.5 font-semibold whitespace-nowrap">{value}</span>
        </div>
      ))}
    </div>
  );
}

// ── Una barra por bloque ───────────────────────────────────────────────────

/**
 * Cada bloque es una barra de 38 px hasta su peso de hoy, hecha con sus activos
 * como tramos. La marca vertical es el objetivo: si el bloque se pasa, lo que
 * excede va rayado; si no llega, un hueco punteado hasta la marca. Lo que
 * añadiría la aportación se pinta en verde al final de la barra.
 */
export function PlanBars({
  plan,
  alloc,
  hot,
  onHover,
  onStep,
}: {
  plan: Plan;
  alloc: Allocation[];
  hot: PlanHot;
  onHover: (hot: PlanHot) => void;
  /** Sube o baja un punto el objetivo del bloque. */
  onStep: (goal: Goal, delta: number) => void;
}) {
  const scale = barScale(plan, alloc);
  const after = new Map(alloc.map((a) => [a.goal.id, a.weightAfterPct]));
  const x = (v: number) => pos((v / scale) * 100);
  const hotBucket = hot ? plan.buckets.find((b) => bucketKey(b) === hot.block) : undefined;
  const box = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ at: TipAt; bucket: PlanBucket; asset: string } | null>(null);
  const tipPos = tip && tip.bucket.positions.find((p) => p.asset.id === tip.asset);
  const info = hotBucket ? (
    <>
      {hotBucket.goal?.name ?? "Sin bloque"} · <span className="priv">{eur(hotBucket.valueEur, 0)}</span> ·{" "}
      {hotBucket.positions.map((p) => `${p.asset.name} ${pp(plan.totalEur > 0 ? (p.valueEur / plan.totalEur) * 100 : 0)}`).join(" · ") || "sin posiciones"}
    </>
  ) : (
    "Pasa el cursor por un bloque para ver qué lo compone"
  );

  return (
    <>
      <div
        ref={box}
        onMouseLeave={() => {
          onHover(null);
          setTip(null);
        }}
        className="relative mt-[26px]"
      >
        <div className="-mx-2 grid items-center gap-4 px-2" style={{ gridTemplateColumns: COLS }}>
          <span />
          <div className="relative h-[18px]">
            {scaleTicks(scale).map((q) => (
              <span key={q} className="absolute -translate-x-1/2 text-[11px] whitespace-nowrap text-mute" style={{ left: x(q) }}>
                {q} %
              </span>
            ))}
          </div>
          <span className="text-right text-[11px] text-mute">hoy · objetivo</span>
        </div>

        {plan.buckets.map((b) => {
          const key = bucketKey(b);
          const goal = b.goal;
          const near = Math.abs(b.driftPct) < 0.5;
          const over = !!goal && b.weightPct > b.targetPct + 0.05;
          const under = !!goal && b.weightPct < b.targetPct - 0.05;
          const to = goal ? (after.get(goal.id) ?? b.weightPct) : b.weightPct;
          const tint = goal ? "var(--acc)" : "var(--ink2)";
          return (
            <div
              key={key}
              onMouseEnter={() => onHover({ block: key })}
              className={`-mx-2 grid items-center gap-4 rounded-xl px-2 py-[9px] transition-colors duration-[120ms] ${hot?.block === key ? "bg-wash" : ""}`}
              style={{ gridTemplateColumns: COLS }}
            >
              <div className="min-w-0">
                <div className="truncate text-[14px] font-semibold" style={{ fontStretch: "104%" }}>
                  {goal?.name ?? "Sin bloque"}
                </div>
                <div className={`truncate text-[12px] ${!goal || near ? "text-mute" : b.gapEur > 0 ? "text-acc" : "text-ink2"}`}>
                  {!goal ? (
                    <>
                      <span className="priv">{eur(b.valueEur, 0)}</span> sin asignar
                    </>
                  ) : near ? (
                    "en su sitio"
                  ) : (
                    <>
                      {b.gapEur > 0 ? "faltan" : "sobran"} <span className="priv">{eur(Math.abs(b.gapEur), 0)}</span>
                    </>
                  )}
                </div>
              </div>

              <div className="relative h-[38px] border-l border-line2">
                <div className="absolute inset-y-0 left-0 flex gap-[2px]" style={{ width: x(b.weightPct) }} onMouseLeave={() => setTip(null)}>
                  {b.positions.map((p, n) => {
                    const isHot = hot?.asset === p.asset.id;
                    const strength = Math.max(14, (goal ? 62 : 40) - n * (goal ? 14 : 9)) + (isHot ? 24 : 0);
                    return (
                      <div
                        key={p.asset.id}
                        onMouseEnter={() => onHover({ block: key, asset: p.asset.id })}
                        onMouseMove={(e) => {
                          const at = tipAt(e, box);
                          if (at) setTip({ at, bucket: b, asset: p.asset.id });
                        }}
                        // Sin rótulo: el nombre del activo va en el tooltip.
                        className="min-w-[2px] rounded-[5px] transition-[background] duration-150"
                        style={{ flex: `${Math.max(p.valueEur, 0)} 1 0`, background: `color-mix(in oklab, ${tint} ${strength}%, var(--card))` }}
                      />
                    );
                  })}
                </div>
                {over && <div className="pointer-events-none absolute inset-y-0 rounded-r-[5px] mix-blend-multiply" style={{ left: x(b.targetPct), width: x(b.weightPct - b.targetPct), background: hatch(6) }} />}
                {under && <div className="pointer-events-none absolute inset-y-0 rounded-r-[5px] border border-l-0 border-dashed border-mute" style={{ left: x(b.weightPct), width: x(b.targetPct - b.weightPct) }} />}
                <div
                  className="pointer-events-none absolute inset-y-0 ml-[2px] rounded-[5px] bg-up transition-[width] duration-300 ease-[cubic-bezier(.2,.8,.2,1)]"
                  style={{ left: x(b.weightPct), width: x(to - b.weightPct) }}
                />
                {goal && <div className="pointer-events-none absolute -inset-y-[7px] -ml-px w-[2px] rounded-[1px] bg-ink" style={{ left: x(b.targetPct) }} />}
              </div>

              <div className="flex items-center justify-end gap-2.5">
                <span className="text-[15px] font-semibold whitespace-nowrap" style={{ fontStretch: "106%" }}>
                  {pp(b.weightPct)}
                </span>
                {goal ? (
                  <div className="flex items-center gap-[2px] rounded-full bg-wash p-[2px]">
                    <StepBtn label={`Bajar el objetivo de ${goal.name}`} disabled={goal.targetPct <= 0} onClick={() => onStep(goal, -1)}>
                      −
                    </StepBtn>
                    <span className="min-w-[38px] text-center text-[12.5px] font-semibold whitespace-nowrap">{target(goal.targetPct)}</span>
                    <StepBtn label={`Subir el objetivo de ${goal.name}`} disabled={goal.targetPct >= 100} onClick={() => onStep(goal, 1)}>
                      +
                    </StepBtn>
                  </div>
                ) : (
                  <span className="w-[90px] text-center text-[12px] text-mute">sin objetivo</span>
                )}
              </div>
            </div>
          );
        })}
        {tip && tipPos && (
          <Tip
            at={tip.at}
            title={tipPos.asset.name}
            sub={tip.bucket.goal?.name ?? "Sin bloque"}
            rows={[
              ["Valor", <span className="priv">{eur(tipPos.valueEur, 0)}</span>],
              ["Peso en el plan", pp(plan.totalEur > 0 ? (tipPos.valueEur / plan.totalEur) * 100 : 0)],
              ...(tip.bucket.positions.length > 1 ? [["Dentro del bloque", pp(tip.bucket.valueEur > 0 ? (tipPos.valueEur / tip.bucket.valueEur) * 100 : 0)] as [string, ReactNode]] : []),
            ]}
          />
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-[18px] text-[12px] text-mute">
        <Key swatch={<span className="h-[9px] w-3.5 rounded-[2px] bg-acc" />}>peso de hoy, por activo</Key>
        <Key swatch={<span className="h-[13px] w-[2px] rounded-[1px] bg-ink" />}>objetivo</Key>
        <Key swatch={<span className="h-[9px] w-3.5 rounded-[2px] bg-acc bg-blend-multiply" style={{ backgroundImage: hatch(5) }} />}>sobra</Key>
        <Key swatch={<span className="h-[9px] w-3.5 rounded-[2px] border border-dashed border-mute" />}>falta</Key>
        <Key swatch={<span className="h-[9px] w-3.5 rounded-[2px] bg-up" />}>con la aportación</Key>
        <span className="min-w-[200px] flex-1 truncate text-right text-ink2">{info}</span>
      </div>
    </>
  );
}

const Key = ({ swatch, children }: { swatch: ReactNode; children: ReactNode }) => (
  <span className="flex items-center gap-1.5">
    {swatch}
    {children}
  </span>
);

function StepBtn({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-[22px] place-items-center rounded-full leading-none text-ink2 transition-[background,color,transform] duration-150 hover:bg-raised hover:text-ink active:scale-90 disabled:pointer-events-none disabled:opacity-35"
    >
      {children}
    </button>
  );
}
