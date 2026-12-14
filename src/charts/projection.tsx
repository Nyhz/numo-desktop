import { useMemo, useState, type ReactNode } from "react";
import { parseNumber } from "../../shared/csv.ts";
import { monthlyWithdrawal, monthsToReach, projectScenarios, projectionDates, type Scenario } from "../../shared/engine/projection.ts";
import { equitySeries, type PropertyView } from "../../shared/engine/realestate.ts";
import { eur, eurAxis, monthLong, num } from "../lib/format.ts";
import { Card, Pills, Priv } from "../ui/kit.tsx";
import { HeroChart, stackModel } from "./hero.tsx";

// Proyección del patrimonio (pantalla Plan): cuánto habría dentro de N años con
// una aportación mensual y una rentabilidad anual dadas, y lo mismo con un margen
// de puntos por debajo y por encima (la franja del gráfico). Al llegar, cuánto se
// podría retirar al mes de la cartera. Las cuentas están en
// `shared/engine/projection.ts`; lo de los inmuebles sale del cuadro de la hipoteca.

const KEY = "numo.proyeccion";
type Rate = "3" | "3.5" | "4";
type Inputs = { monthly: string; annual: string; margin: string; years: "10" | "20" | "30"; goal: string; rate: Rate };
const RATES: Array<readonly [Rate, string]> = [["3", "3 %"], ["3.5", "3,5 %"], ["4", "4 %"]];
const SCENARIO_NAME: Record<Scenario["key"], string> = { low: "Pesimista", mid: "Central", high: "Optimista" };

export function Projection({
  portfolio,
  reserve,
  homes,
  today,
  suggestedMonthly,
}: {
  portfolio: number;
  /** Fondo de emergencia: cuenta para el patrimonio y se deja tal cual. */
  reserve: number;
  homes: PropertyView[];
  today: string;
  /** Aportación media mensual del último año, como punto de partida. */
  suggestedMonthly: number;
}) {
  const [inputs, setInputs] = useState<Inputs>(() => {
    const base: Inputs = { monthly: num(suggestedMonthly, 0), annual: "5", margin: "2", years: "20", goal: "", rate: "3.5" };
    try {
      return { ...base, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Inputs>) };
    } catch {
      return base;
    }
  });
  const set = (patch: Partial<Inputs>) => {
    const next = { ...inputs, ...patch };
    setInputs(next);
    localStorage.setItem(KEY, JSON.stringify(next));
  };

  const monthly = Math.max(0, parseNumber(inputs.monthly.replace(/\./g, "")) || 0);
  const annual = Math.min(30, Math.max(-20, parseNumber(inputs.annual) || 0));
  const margin = Math.min(10, Math.max(0, parseNumber(inputs.margin) || 0));
  const rate = RATES.some(([r]) => r === inputs.rate) ? +inputs.rate : 3.5;
  const goal = Math.max(0, parseNumber(inputs.goal.replace(/\./g, "")) || 0);
  const months = +inputs.years * 12;

  const view = useMemo(() => {
    const dates = projectionDates(today, months);
    // La cartera, con la rentabilidad dada y, si hay margen, con algo menos y algo más.
    const scenarios = projectScenarios(portfolio, monthly, annual, margin, months);
    const cartera = scenarios.find((x) => x.key === "mid")!.values;
    const inmuebles = equitySeries(homes, dates);
    // Lo que no depende del mercado: la vivienda que se va pagando y el fondo, tal cual.
    const rest = (i: number) => inmuebles[i]! + reserve;
    const total = cartera.map((v, i) => v + rest(i));
    const totals = scenarios.map((x) => ({ ...x, total: x.values.map((v, i) => v + rest(i)) }));
    // Sin rentabilidad: lo que habría solo con ahorrar.
    const saved = dates.map((_, i) => portfolio + monthly * i + rest(i));
    return { dates, cartera, inmuebles, total, totals, saved };
  }, [today, months, portfolio, reserve, monthly, annual, margin, homes]);

  const low = view.totals.find((x) => x.key === "low");
  const high = view.totals.find((x) => x.key === "high");
  const pctText = (v: number) => `${num(v, 1)} %`;

  const model = useMemo(
    () =>
      stackModel({
        dates: view.dates,
        axis: eurAxis,
        format: (v) => eur(v, 0),
        priv: true,
        series: [
          ...(homes.length ? [{ label: "Inmuebles · lo que ya será tuyo", color: "var(--s8)", values: view.inmuebles }] : []),
          ...(reserve > 0 ? [{ label: "Fondo de emergencia", color: "var(--s2)", values: view.dates.map(() => reserve) }] : []),
          { label: "Cartera", color: "var(--acc)", values: view.cartera },
        ],
        band: low && high ? { low: low.total, high: high.total, color: "var(--acc)", labels: [`Patrimonio con un ${pctText(low.annualPct)}`, `Patrimonio con un ${pctText(high.annualPct)}`] } : undefined,
        lines: [
          { label: "Sin rentabilidad, solo lo ahorrado", color: "var(--mute)", values: view.saved, dash: "4 4" },
          // El objetivo se dibuja si queda a la vista: uno muy lejano aplastaría el gráfico.
          ...(goal > 0 && goal <= (high ?? view.totals[0]!).total[months]! * 1.2 ? [{ label: "Objetivo", color: "var(--ink2)", values: view.dates.map(() => goal), dash: "2 5" }] : []),
        ],
      }),
    // `low` y `high` salen de `view`.
    [view, homes.length, reserve, goal, months],
  );

  const end = months;
  const contributed = monthly * months;
  const grown = view.cartera[end]! - portfolio - contributed;
  // Lo que dice de cada escenario la tabla de debajo del gráfico.
  type Total = (typeof view.totals)[number];
  const rows: Array<{ label: ReactNode; cell: (x: Total) => ReactNode; hint: string }> = [
    { label: "Cartera", cell: (x) => <Priv>{eur(x.values[end]!, 0)}</Priv>, hint: "Solo la cartera: sin los inmuebles ni el fondo de emergencia" },
    { label: "Podrías retirar al mes", cell: (x) => <Priv>{eur(monthlyWithdrawal(x.values[end]!, rate), 0)}</Priv>, hint: `El ${pctText(rate)} de la cartera cada año, repartido en doce meses` },
  ];
  if (goal > 0)
    rows.push({
      label: (
        <>
          Llegas a <Priv>{eur(goal, 0)}</Priv> en
        </>
      ),
      cell: (x) => reachText(x.total),
      hint: "Cuándo alcanza el objetivo todo el patrimonio",
    });
  const reachText = (total: number[]) => {
    const m = monthsToReach(total, goal);
    return m == null ? `no en ${inputs.years} años` : m === 0 ? "ya" : monthLong(view.dates[m]!.slice(0, 7));
  };
  const field = "field h-8 text-right";

  return (
    <Card title="Proyección del patrimonio" note="una cuenta, no una predicción: los mercados no suben en línea recta">
      <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
        <label className="block">
          <span className="mb-1.5 block text-[12px] text-ink2">Aportación al mes</span>
          <span className="relative block w-[130px]">
            <input className={`${field} pr-7`} inputMode="decimal" value={inputs.monthly} onChange={(e) => set({ monthly: e.target.value })} />
            <span className="pointer-events-none absolute top-1.5 right-2.5 text-mute">€</span>
          </span>
        </label>
        <label className="block">
          <span className="mb-1.5 block text-[12px] text-ink2">Rentabilidad anual</span>
          <span className="relative block w-[96px]">
            <input className={`${field} pr-7`} inputMode="decimal" value={inputs.annual} onChange={(e) => set({ annual: e.target.value })} />
            <span className="pointer-events-none absolute top-1.5 right-2.5 text-mute">%</span>
          </span>
        </label>
        <label className="block" title="Dibuja la misma cuenta con esos puntos de rentabilidad de menos y de más. Con 0 no hay franja.">
          <span className="mb-1.5 block text-[12px] text-ink2">Margen</span>
          <span className="relative block w-[104px]">
            <span className="pointer-events-none absolute top-1.5 left-2.5 text-mute">±</span>
            <input className={`${field} pr-9 pl-6`} inputMode="decimal" value={inputs.margin} onChange={(e) => set({ margin: e.target.value })} />
            <span className="pointer-events-none absolute top-1.5 right-2.5 text-mute">pts</span>
          </span>
        </label>
        <div>
          <span className="mb-1.5 block text-[12px] text-ink2">Horizonte</span>
          {/* A la altura de los campos de al lado, que son algo más altos que las píldoras. */}
          <div className="flex h-8 items-center">
            <Pills label="Horizonte de la proyección" size="sm" value={inputs.years} onChange={(years) => set({ years })} options={[["10", "10 años"], ["20", "20 años"], ["30", "30 años"]]} />
          </div>
        </div>
        <label className="block">
          <span className="mb-1.5 block text-[12px] text-ink2">Objetivo (opcional)</span>
          <span className="relative block w-[150px]">
            <input className={`${field} pr-7`} inputMode="decimal" placeholder="p. ej. 500.000" value={inputs.goal} onChange={(e) => set({ goal: e.target.value })} />
            <span className="pointer-events-none absolute top-1.5 right-2.5 text-mute">€</span>
          </span>
        </label>
        <div className="ml-auto text-right">
          <div className="text-[12px] text-mute">En {inputs.years} años · {monthLong(view.dates[end]!.slice(0, 7))}</div>
          <div className="priv text-[30px] leading-[1.1] font-medium tracking-[-0.01em]" style={{ fontStretch: "108%" }}>
            {eur(view.total[end]!, 0)}
          </div>
          {low && high && (
            <div className="text-[12px] text-ink2">
              entre <Priv>{eur(low.total[end]!, 0)}</Priv> y <Priv>{eur(high.total[end]!, 0)}</Priv>
            </div>
          )}
        </div>
      </div>

      <HeroChart model={model} height={220} />

      <div className="mt-3 flex flex-wrap gap-x-7 gap-y-1.5 text-[12.5px] text-ink2">
        <span>
          Cartera <Priv>{eur(view.cartera[end]!, 0)}</Priv>: hoy <Priv>{eur(portfolio, 0)}</Priv>, más <Priv>{eur(contributed, 0)}</Priv> aportados y <Priv>{eur(grown, 0)}</Priv> de rentabilidad
        </span>
        {reserve > 0 && (
          <span>
            Fondo de emergencia <Priv>{eur(reserve, 0)}</Priv>, tal cual está
          </span>
        )}
        {homes.length > 0 && (
          <span>
            Inmuebles <Priv>{eur(view.inmuebles[end]!, 0)}</Priv>, por la hipoteca que se va pagando (sin revalorización)
          </span>
        )}
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="wide font-semibold">Al llegar, en {monthLong(view.dates[end]!.slice(0, 7))}</span>
        <span className="flex flex-wrap items-center gap-2 text-[12px] text-ink2">
          retirando cada año el
          <Pills label="Porcentaje de la cartera que se retira cada año" size="sm" value={String(rate) as Rate} onChange={(r) => set({ rate: r })} options={RATES} />
          de la cartera
        </span>
      </div>
      <div className="mt-2 overflow-x-auto">
        <div className="grid min-w-[420px] items-baseline text-right tabular-nums" style={{ gridTemplateColumns: `minmax(150px,1.5fr) repeat(${view.totals.length}, minmax(96px,1fr))` }} role="table" aria-label="La proyección en cada escenario">
          <div className="contents text-[11.5px] text-mute" role="row">
            <span />
            {view.totals.map((x) => (
              <span key={x.key} className="pb-2 pl-4" role="columnheader">
                {view.totals.length > 1 ? `${SCENARIO_NAME[x.key]} · ${pctText(x.annualPct)}` : `Con un ${pctText(x.annualPct)}`}
              </span>
            ))}
          </div>
          {rows.map(({ label, cell, hint }, i) => (
            <div key={i} className="contents" role="row" title={hint}>
              <span className="border-t border-line py-2 text-left text-[12.5px] text-ink2">{label}</span>
              {view.totals.map((x) => (
                <span key={x.key} className={`border-t border-line py-2 pl-4 whitespace-nowrap ${x.key === "mid" ? "font-semibold" : "text-ink2"}`} role="cell">
                  {cell(x)}
                </span>
              ))}
            </div>
          ))}
        </div>
      </div>
      <p className="mt-2.5 text-[12px] text-pretty text-mute">
        Pon la rentabilidad descontando la inflación (un 4–5 % es habitual para una cartera de bolsa global) y las cifras estarán en euros de hoy. El margen repite la cuenta con algo menos y algo más de rentabilidad cada año: no es una
        probabilidad. La retirada cuenta solo la cartera. La aportación sugerida es tu media mensual del último año.
      </p>
    </Card>
  );
}
