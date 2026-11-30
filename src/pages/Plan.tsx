import { GripVertical, Plus, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useLocation } from "wouter";
import { parseNumber } from "../../shared/csv.ts";
import { buildPlan, planContribution } from "../../shared/engine/plan.ts";
import { viewProperties } from "../../shared/engine/realestate.ts";
import type { Goal } from "../../shared/types.ts";
import { contributionSpan, offAfter } from "../charts/plan-math.ts";
import { NO_BLOCK, PlanBars, PlanCurve, PlanSplit, type PlanHot } from "../charts/plan.tsx";
import { Projection } from "../charts/projection.tsx";
import { assignAsset, derive, removeGoal, reorderGoals, reserveIds, saveGoal, useApp } from "../data/store.ts";
import { eur, num, pct, pctOf, seriesColor } from "../lib/format.ts";
import { Btn, Card, Dot, Empty, IconBtn, Kpi, Kpis, Priv, toast } from "../ui/kit.tsx";
import { useFlip } from "../ui/motion.ts";
import { L, THead, TRow, Table, Welcome } from "./common.tsx";

const pp = (v: number) => pctOf(v);
/** Atajos de importe para la próxima aportación. */
const SHORTCUTS = [500, 1000, 2500, 5000];
const AMOUNT_KEY = "numo.aportacion";

const byOrder = (a: Goal, b: Goal) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name);
const moveItem = <T,>(list: T[], from: number, to: number): T[] => {
  const out = [...list];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
};

/** Asa de una fila: arrastrar con el ratón, o las flechas con el foco en ella. */
type Grip = { onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void; onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => void };

/** Fila editable de un bloque: se guarda al salir del campo o con Intro. */
function GoalRow({ goal, used, grip, dragging, style }: { goal: Goal; used: number; grip: Grip; dragging: boolean; style?: CSSProperties }) {
  const [name, setName] = useState(goal.name);
  const [target, setTarget] = useState(String(goal.targetPct).replace(".", ","));
  useEffect(() => {
    setName(goal.name);
    setTarget(String(goal.targetPct).replace(".", ","));
  }, [goal.name, goal.targetPct]);

  const save = async () => {
    const targetPct = parseNumber(target);
    if (targetPct == null || Number.isNaN(targetPct)) return setTarget(String(goal.targetPct).replace(".", ","));
    if (name.trim() === goal.name && targetPct === goal.targetPct) return;
    const res = await saveGoal({ name, targetPct }, goal.id);
    if (!res.ok) {
      toast(res.error, { tone: "error" });
      setName(goal.name);
      setTarget(String(goal.targetPct).replace(".", ","));
    }
  };
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => e.key === "Enter" && e.currentTarget.blur();
  const remove = async () => {
    const res = await removeGoal(goal.id);
    if (res.ok) toast(`Bloque «${goal.name}» eliminado${used ? "; sus activos quedan sin asignar" : ""}`);
    else toast(res.error, { tone: "error" });
  };

  return (
    <div
      data-flip={goal.id}
      data-flip-hold={dragging ? "" : undefined}
      className={`group/row relative flex items-center gap-2.5 border-t border-line py-2 pr-5 pl-2 ${dragging ? "z-10 rounded-[10px] border-transparent bg-raised shadow-[var(--shadow)]" : "bg-card transition-transform duration-150"}`}
      style={style}
    >
      <button
        type="button"
        data-grip={goal.id}
        aria-label={`Mover el bloque ${goal.name} (arrastra, o usa las flechas arriba y abajo)`}
        title="Arrastra para cambiar el orden"
        className={`-mr-1 inline-grid h-8 w-5 shrink-0 touch-none place-items-center rounded-md text-mute transition-opacity hover:text-ink focus-visible:opacity-100 ${dragging ? "cursor-grabbing opacity-100" : "cursor-grab opacity-40 group-hover/row:opacity-100"}`}
        {...grip}
      >
        <GripVertical size={14} />
      </button>
      <Dot color={seriesColor(goal.color)} size={8} />
      <input className="field h-8 min-w-0 flex-1" aria-label="Nombre del bloque" value={name} onChange={(e) => setName(e.target.value)} onBlur={save} onKeyDown={onKey} />
      <div className="relative w-[84px] shrink-0">
        <input className="field h-8 pr-7 text-right" inputMode="decimal" aria-label={`Peso objetivo de ${goal.name}`} value={target} onChange={(e) => setTarget(e.target.value)} onBlur={save} onKeyDown={onKey} />
        <span className="pointer-events-none absolute top-1.5 right-2.5 text-mute">%</span>
      </div>
      <IconBtn label={`Eliminar el bloque ${goal.name}`} onClick={remove}>
        <Trash2 size={14} />
      </IconBtn>
    </div>
  );
}

type Drag = { id: string; from: number; dy: number; h: number };

/**
 * Los bloques en su orden, que es también el de la gráfica. Se reordenan
 * arrastrando el asa o con las flechas, y «Ordenar por peso» los deja de mayor a
 * menor objetivo de una vez (no se reordenan solos: las filas saltarían
 * mientras se ajusta un peso).
 */
function GoalList({ goals, usedOf }: { goals: Goal[]; usedOf: (id: string) => number }) {
  const sorted = useMemo(() => [...goals].sort(byOrder), [goals]);
  // El orden recién soltado, mientras el almacén lo guarda.
  const [pending, setPending] = useState<string[] | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const turn = useRef(0);
  const refocus = useRef<string | null>(null);

  const rank = (id: string) => (pending ? pending.indexOf(id) : -1);
  const base = pending ? [...sorted].sort((a, b) => (rank(a.id) < 0 ? 1e9 : rank(a.id)) - (rank(b.id) < 0 ? 1e9 : rank(b.id))) : sorted;
  const to = drag ? Math.round(drag.from + drag.dy / drag.h) : -1;
  const shown = drag ? moveItem(base, drag.from, to) : base;
  const box = useFlip<HTMLDivElement>(shown.map((g) => g.id).join());

  // Al mover con el teclado la fila cambia de sitio: el foco ha de seguir en su asa.
  useLayoutEffect(() => {
    if (!refocus.current) return;
    box.current?.querySelector<HTMLElement>(`[data-grip="${refocus.current}"]`)?.focus();
    refocus.current = null;
  });

  const persist = async (order: Goal[]) => {
    const ids = order.map((g) => g.id);
    if (ids.join() === sorted.map((g) => g.id).join()) return;
    const mine = ++turn.current;
    setPending(ids);
    const res = await reorderGoals(ids);
    if (mine === turn.current) setPending(null);
    if (!res.ok) toast(res.error, { tone: "error" });
  };

  const gripFor = (g: Goal, from: number): Grip => ({
    onPointerDown: (e) => {
      if (e.button !== 0 || base.length < 2) return;
      e.preventDefault();
      const h = e.currentTarget.closest<HTMLElement>("[data-flip]")!.offsetHeight;
      const startY = e.clientY;
      // Sin salirse de la lista.
      const clamp = (dy: number) => Math.max(-from * h, Math.min((base.length - 1 - from) * h, dy));
      setDrag({ id: g.id, from, dy: 0, h });
      document.body.style.cursor = "grabbing";
      const move = (ev: PointerEvent) => setDrag((d) => d && { ...d, dy: clamp(ev.clientY - startY) });
      const end = (ev: PointerEvent) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        document.body.style.cursor = "";
        setDrag(null);
        const dest = Math.round(from + clamp(ev.clientY - startY) / h);
        if (ev.type === "pointerup" && dest !== from) void persist(moveItem(base, from, dest));
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
    },
    onKeyDown: (e) => {
      const dest = e.key === "ArrowUp" ? from - 1 : e.key === "ArrowDown" ? from + 1 : -1;
      if (dest < 0 || dest >= base.length) return;
      e.preventDefault();
      refocus.current = g.id;
      void persist(moveItem(base, from, dest));
    },
  });

  return (
    <div ref={box} className={`relative ${drag ? "select-none" : ""}`}>
      {shown.map((g, i) => {
        const dragging = drag?.id === g.id;
        return (
          <GoalRow
            key={g.id}
            goal={g}
            used={usedOf(g.id)}
            grip={gripFor(g, i)}
            dragging={dragging}
            // La fila arrastrada va ya en su hueco nuevo: el resto del desplazamiento la deja bajo el cursor.
            // Las demás se apartan animadas (useFlip); al soltar, la arrastrada se asienta con la transición.
            style={dragging ? { transform: `translateY(${drag.dy - (to - drag.from) * drag.h}px)` } : undefined}
          />
        );
      })}
    </div>
  );
}

/** Los bloques de mayor a menor objetivo; los que empatan, en el orden que tenían. */
const byWeight = (goals: Goal[]) => [...goals].sort(byOrder).sort((a, b) => b.targetPct - a.targetPct);

export function Plan() {
  const state = useApp((s) => (s.demo ?? s.loaded).state);
  const [, go] = useLocation();
  // El plan es de toda la cartera: no depende del filtro de cuentas.
  const d = derive(state, null);

  // Los pasos del stepper se ven al instante y se guardan en orden, uno detrás de otro:
  // `draft` es el objetivo pulsado que el almacén aún no ha confirmado.
  const [draft, setDraft] = useState<Record<string, number>>({});
  const saving = useRef<Promise<void>>(Promise.resolve());
  const goals = useMemo(() => state.goals.map((g) => (draft[g.id] == null ? g : { ...g, targetPct: draft[g.id]! })), [state.goals, draft]);
  useEffect(() => {
    setDraft((cur) => {
      const left = Object.entries(cur).filter(([id, v]) => state.goals.some((g) => g.id === id && g.targetPct !== v));
      return left.length === Object.keys(cur).length ? cur : Object.fromEntries(left);
    });
  }, [state.goals]);

  const plan = useMemo(() => buildPlan(d.positions, goals), [d.positions, goals]);
  const [amountText, setAmountText] = useState(() => localStorage.getItem(AMOUNT_KEY) ?? num(SHORTCUTS[1]!, 0));
  const [typing, setTyping] = useState(false);
  const [newName, setNewName] = useState("");
  const [hot, setHot] = useState<PlanHot>(null);

  const parsed = parseNumber(amountText.replace(/\./g, ""));
  const amount = parsed != null && parsed > 0 ? parsed : 0;
  const alloc = useMemo(() => planContribution(plan, amount), [plan, amount]);
  const after = useMemo(() => offAfter(plan, amount, alloc), [plan, amount, alloc]);

  // Para la proyección: lo que vale hoy la cartera, los inmuebles y lo que se viene aportando al mes.
  const homes = useMemo(() => viewProperties(state, d.today), [state, d.today]);
  // El fondo de emergencia no se invierte: ni crece con la cartera ni cuenta como aportación.
  const invested = useMemo(() => {
    const ids = reserveIds(state);
    return ids.length ? derive(state, state.accounts.filter((a) => !ids.includes(a.id)).map((a) => a.id)) : null;
  }, [state]);
  const tl = (invested ?? d).timeline;
  const portfolioNow = tl.n ? tl.total[tl.n - 1]! : 0;
  const reserveNow = invested && d.timeline.n ? Math.max(0, d.timeline.total[d.timeline.n - 1]! - portfolioNow) : 0;
  const suggestedMonthly = useMemo(() => {
    let net = 0;
    const from = Math.max(0, tl.n - 365);
    for (let i = from; i < tl.n; i++) net += tl.inflow[i]! - tl.outflow[i]!;
    const months = Math.max(1, (tl.n - from) / 30.44);
    return Math.max(0, Math.round(net / months / 50) * 50);
  }, [tl]);

  if (state.accounts.length === 0) return <Welcome />;

  const writeAmount = (text: string) => {
    setAmountText(text);
    localStorage.setItem(AMOUNT_KEY, text);
  };
  const setAmount = (v: number) => {
    setTyping(false);
    writeAmount(num(v, 2));
  };

  const addGoal = async () => {
    if (!newName.trim()) return;
    const res = await saveGoal({ name: newName, targetPct: Math.max(0, Math.round(100 - plan.targetSum)) });
    if (!res.ok) return toast(res.error, { tone: "error" });
    setNewName("");
  };

  const stepTarget = (goal: Goal, delta: number) => {
    const next = Math.round(Math.max(0, Math.min(100, goal.targetPct + delta)) * 100) / 100;
    if (next === goal.targetPct) return;
    setDraft((cur) => ({ ...cur, [goal.id]: next }));
    saving.current = saving.current.then(async () => {
      const res = await saveGoal({ name: goal.name, targetPct: next }, goal.id);
      if (res.ok) return;
      toast(res.error, { tone: "error" });
      setDraft((cur) => Object.fromEntries(Object.entries(cur).filter(([id]) => id !== goal.id)));
    });
  };

  const sortedByWeight = byWeight(goals).every((g, i, list) => i === 0 || list[i - 1]!.sortOrder < g.sortOrder);
  const sortByWeight = () => {
    // Detrás de los pesos que aún se estén guardando, para ordenar con los definitivos.
    const ids = byWeight(goals).map((g) => g.id);
    saving.current = saving.current.then(async () => {
      const res = await reorderGoals(ids);
      if (!res.ok) toast(res.error, { tone: "error" });
    });
  };

  if (state.goals.length === 0) {
    return (
      <Empty
        title="Define tu plan de inversión"
        action={
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void addGoal();
            }}
          >
            <input className="field w-56" data-autofocus autoFocus placeholder="p. ej. Global" value={newName} onChange={(e) => setNewName(e.target.value)} />
            <Btn variant="cta" type="submit">
              Crear el primer bloque
            </Btn>
          </form>
        }
      >
        Un plan reparte tu cartera en bloques con un peso objetivo: Global 60 %, Emergentes 15 %, Oro 5 %… Numo te dice cuánto te alejas de él y dónde poner la próxima aportación.
      </Empty>
    );
  }

  const [offInt, offDec = "0"] = num(plan.offPct, 2, 2).split(",");
  const offEur = (plan.offPct / 100) * plan.totalEur;
  const sumOff = Math.abs(plan.targetSum - 100) > 0.005;
  const held = new Set(d.positions.map((p) => p.asset.id));
  const withGoal = plan.buckets.filter((b) => b.goal);
  const under = [...withGoal].sort((x, y) => y.gapEur - x.gapEur)[0];
  const over = [...withGoal].sort((x, y) => x.gapEur - y.gapEur)[0];
  const loose = plan.buckets.find((b) => !b.goal);
  const custom = amount > 0 && !SHORTCUTS.includes(amount);
  // El campo de importe exacto solo enseña cifra cuando no coincide con un atajo (o mientras se escribe).
  const shown = custom || typing ? amountText : "";
  const amountLabel = eur(amount, Number.isInteger(amount) ? 0 : 2);
  const span = contributionSpan(plan, amount, Math.max(...SHORTCUTS));
  const receives = alloc.some((a) => a.amountEur > 0);

  return (
    <div className="screen flex flex-col gap-5">
      <section className="px-1 pt-2">
        <div className="flex flex-wrap items-end justify-between gap-5">
          <div>
            <div className="text-[12px] text-mute">Fuera de sitio respecto al plan</div>
            <div className="mt-0.5 text-[56px] leading-[1.05] font-medium tracking-[-0.02em]" style={{ fontStretch: "108%" }}>
              {offInt}
              <span className="text-mute">,{offDec} %</span>
            </div>
            <div className="mt-1.5 flex min-h-5 flex-wrap items-baseline gap-2.5 text-[13.5px]">
              <span className="text-ink2">
                <Priv>{eur(offEur, 0)}</Priv> habría que mover para cumplirlo exactamente
              </span>
              {sumOff && <span className="font-[550] text-acc">· los objetivos suman {pp(plan.targetSum)}, no 100 %</span>}
            </div>
          </div>

          <div className="flex flex-col items-end gap-1.5 pb-0.5">
            <div className="text-[12px] text-mute">Próxima aportación</div>
            <div className="flex flex-wrap items-center justify-end gap-3.5">
              <span className="text-[30px] leading-[1.1] font-medium tracking-[-0.01em] whitespace-nowrap text-up" style={{ fontStretch: "108%" }}>
                +{amountLabel}
              </span>
              <div role="group" aria-label="Importe de la próxima aportación" className="flex items-center gap-0.5 rounded-full bg-wash p-[3px]">
                {SHORTCUTS.map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={amount === v}
                    onClick={() => setAmount(v)}
                    className={`rounded-full px-[11px] py-1 text-[12px] font-medium whitespace-nowrap transition-[background,color] duration-200 active:scale-[.96] ${
                      amount === v ? "bg-raised text-ink shadow-[var(--shadow-active)]" : "text-mute hover:text-ink"
                    }`}
                  >
                    {eur(v, 0)}
                  </button>
                ))}
                {/* Importe exacto: una píldora más del grupo, activa cuando el importe no es ninguno de los atajos. */}
                <label
                  className={`flex cursor-text items-center gap-1 rounded-full py-1 pr-[11px] pl-2 text-[12px] font-medium transition-[background,color] duration-200 focus-within:outline-2 focus-within:outline-acc ${
                    custom ? "bg-raised text-ink shadow-[var(--shadow-active)]" : "text-mute hover:text-ink"
                  }`}
                >
                  <input
                    className="bg-transparent text-right text-ink placeholder:text-mute"
                    // Tan ancho como lo escrito; el contorno de foco lo dibuja la píldora entera.
                    style={{ width: `${Math.max(4, shown.length)}ch`, outline: "none" }}
                    inputMode="decimal"
                    placeholder="otro"
                    aria-label="Importe exacto de la aportación"
                    value={shown}
                    onChange={(e) => {
                      setTyping(true);
                      writeAmount(e.target.value);
                    }}
                    onBlur={() => {
                      setTyping(false);
                      if (amount > 0) writeAmount(num(amount, 2));
                    }}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  />
                  €
                </label>
              </div>
            </div>
            <div className="text-[12.5px] whitespace-nowrap text-ink2">
              {!receives ? (
                "elige un importe y verás cuánto corrige"
              ) : after < plan.offPct - 0.005 ? (
                <>
                  la desviación {after <= plan.offPct ? "bajaría" : "subiría"} de <span className="font-semibold text-ink">{pp(plan.offPct)}</span> a{" "}
                  <span className={`font-semibold ${after <= plan.offPct ? "text-up" : "text-down"}`}>{pp(after)}</span>
                </>
              ) : (
                <>
                  la desviación se quedaría en <span className="font-semibold text-ink">{pp(after)}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <PlanBars plan={plan} alloc={alloc} hot={hot} onHover={setHot} onStep={stepTarget} />
      </section>

      <Kpis>
        <Kpi
          label="Bloques"
          note={
            <>
              <span className={sumOff ? "font-[550] text-acc" : ""}>suman {pp(plan.targetSum)}</span> · en el plan <Priv>{eur(plan.totalEur, 0)}</Priv>
            </>
          }
        >
          {state.goals.length}
        </Kpi>
        <Kpi priv label="Donde más falta" note={under && under.gapEur > 0 ? under.goal!.name : "ningún bloque por debajo"}>
          <span className={under && under.gapEur > 0 ? "text-acc" : ""}>{eur(Math.max(0, under?.gapEur ?? 0), 0)}</span>
        </Kpi>
        <Kpi priv label="Donde más sobra" note={over && over.gapEur < 0 ? over.goal!.name : "ningún bloque por encima"}>
          {eur(Math.max(0, -(over?.gapEur ?? 0)), 0)}
        </Kpi>
        <Kpi priv label="Sin bloque" note={plan.excluded.length ? <>posiciones por asignar · fuera del plan <Priv>{eur(plan.excludedEur, 0)}</Priv> ({plan.excluded.length})</> : "posiciones por asignar"}>
          {eur(loose?.valueEur ?? 0, 0)}
        </Kpi>
      </Kpis>

      <div className="grid items-start gap-5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))" }}>
        <Card title="Cuánto corrige cada euro" note="pulsa o arrastra para elegir el importe">
          <PlanCurve plan={plan} amount={amount} max={span} onPick={setAmount} />
          <p className="mt-3 text-[12px] text-pretty text-mute">Cuanto más baja la curva, más cerca del plan. Como todo va a un solo bloque, a partir de cierto importe ese bloque se pasa de su objetivo y la curva vuelve a subir.</p>
        </Card>

        <Card title={`Dónde poner los ${amountLabel}`} note="una sola operación, sin vender nada">
          {receives ? (
            <>
              <PlanSplit alloc={alloc} amount={amount} />
              <p className="mt-2.5 text-[12px] text-pretty text-mute">Todo va al bloque al que hoy le faltan más euros, aunque quede por encima de su objetivo: una operación en vez de varias, para ahorrar comisiones.</p>
            </>
          ) : (
            <div className="text-mute">{amount > 0 ? "Ningún bloque tiene objetivo todavía: dale un peso a alguno y verás cómo repartirlo." : "Elige o escribe cuánto vas a aportar y verás cómo repartirlo."}</div>
          )}
        </Card>
      </div>

      <div className="flex flex-wrap items-start gap-5">
        <Card
          title="Bloques del plan"
          pad={false}
          className="flex-[1_1_340px]"
          aside={
            <>
              {!sortedByWeight && (
                <Btn size="sm" variant="ghost" className="-my-1" onClick={sortByWeight}>
                  Ordenar por peso
                </Btn>
              )}
              <span className={sumOff ? "font-[550] text-acc" : "text-mute"}>suman {pp(plan.targetSum)}</span>
            </>
          }
        >
          <GoalList goals={goals} usedOf={(id) => plan.buckets.find((b) => b.goal?.id === id)?.positions.length ?? 0} />
          <form
            className="flex items-center gap-2.5 border-t border-line px-5 py-3"
            onSubmit={(e) => {
              e.preventDefault();
              void addGoal();
            }}
          >
            <Plus size={14} className="shrink-0 text-mute" />
            <input className="field h-8 min-w-0 flex-1" placeholder="Nuevo bloque" aria-label="Nombre del nuevo bloque" value={newName} onChange={(e) => setNewName(e.target.value)} />
            <Btn type="submit" disabled={!newName.trim()}>
              Añadir
            </Btn>
          </form>
        </Card>

        <Card title="Qué activo va en cada bloque" pad={false} className="flex-[2.4_1_560px] overflow-hidden" note="lo que marques como «fuera del plan» no cuenta en ningún bloque">
          <div onMouseLeave={() => setHot(null)}>
            <Table cols="minmax(150px,1fr) 92px 62px 184px 122px" compact="minmax(150px,1fr) 92px 184px 122px" minWidth={700}>
              <THead>
                <L>Activo</L>
                <span>Valor</span>
                <span className="opt">Peso</span>
                <L>Bloque</L>
                <L>En el plan</L>
              </THead>
              {[...state.assets]
                .filter((a) => held.has(a.id))
                .sort((a, b) => (d.positions.find((p) => p.asset.id === b.id)?.valueEur ?? 0) - (d.positions.find((p) => p.asset.id === a.id)?.valueEur ?? 0))
                .map((a) => {
                  const p = d.positions.find((x) => x.asset.id === a.id);
                  const g = state.goals.find((x) => x.id === a.goalId);
                  const block = a.planExcluded ? null : (g?.id ?? NO_BLOCK);
                  const set = async (goalId: string | null, excluded: boolean) => {
                    const res = await assignAsset(a.id, goalId, excluded);
                    if (!res.ok) toast(res.error, { tone: "error" });
                  };
                  return (
                    <TRow key={a.id} linked={block != null && hot?.block === block} onMouseEnter={() => setHot(block ? { block, asset: a.id } : null)}>
                      <L className="truncate">
                        <button type="button" className="max-w-full truncate font-[550] hover:text-acc" onClick={() => go(`/activo/${a.id}`)}>
                          {a.name}
                        </button>
                      </L>
                      <span className="priv">{eur(p?.valueEur ?? 0, 0)}</span>
                      <span className="opt text-ink2">{a.planExcluded || !plan.totalEur ? "—" : pct((p?.valueEur ?? 0) / plan.totalEur)}</span>
                      <L className="flex items-center gap-2">
                        <Dot color={g ? seriesColor(g.color) : "var(--line2)"} size={8} />
                        <select className="field h-8" aria-label={`Bloque de ${a.name}`} disabled={a.planExcluded} value={a.goalId ?? ""} onChange={(e) => void set(e.target.value || null, false)}>
                          <option value="">Sin bloque</option>
                          {[...state.goals].sort(byOrder).map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name}
                            </option>
                          ))}
                        </select>
                      </L>
                      <L>
                        <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] whitespace-nowrap text-ink2">
                          <input type="checkbox" className="accent-[var(--acc)]" checked={!a.planExcluded} onChange={(e) => void set(a.goalId, !e.target.checked)} />
                          {a.planExcluded ? "fuera del plan" : "cuenta"}
                        </label>
                      </L>
                    </TRow>
                  );
                })}
            </Table>
          </div>
        </Card>
      </div>

      {portfolioNow > 0 && <Projection portfolio={portfolioNow} reserve={reserveNow} homes={homes} today={d.today} suggestedMonthly={suggestedMonthly} />}
    </div>
  );
}
