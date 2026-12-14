import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { isoOf } from "../../shared/dates.ts";
import { attribution } from "../../shared/engine/attribution.ts";
import { equitySeries, viewProperties } from "../../shared/engine/realestate.ts";
import { monthlyReturns, netInvested, periodStats, returnIndex, sessionChange, totalsIn } from "../../shared/engine/timeline.ts";
import { HeroChart, HeroLegend, bandModel, lineModel, stackModel, type HeroModel, type Row } from "../charts/hero.tsx";
import { DrawdownCard } from "../charts/drawdown.tsx";
import { MonthHeatmap, RepartoRing, ReturnBars, treeGroups, type TreeItem } from "../charts/viz.tsx";
import { benchmarkReturns } from "../data/benchmark.ts";
import { ensureBenchmark, rangeBase, setBenchmark, useApp, useBenchmark, useInvested, type Derived } from "../data/store.ts";
import { dateShort, eur, eurAxis, eurSigned, num, pctSigned, seriesColor } from "../lib/format.ts";
import { openDialog } from "../ui/dialogs.ts";
import { usePrivate } from "../ui/privacy.ts";
import { BigMoney, Btn, Card, Empty, HeaderSlot, Money, Num, Pills, Priv, toneOf } from "../ui/kit.tsx";
import { KIND_ORDER, PeriodPills, RANGE_SHORT, Welcome, kindColor, kindLabel } from "./common.tsx";
import { BenchPicker } from "./BenchPicker.tsx";
import { GainSources } from "./GainSources.tsx";

type Mode = "valor" | "pat" | "cuenta" | "tipo" | "rent";
/**
 * Cifras clave: la ganancia total manda, con lo aportado y en qué se reparte
 * (latente y realizado); al lado, el resto en una lista de nombre y cifra, con
 * las cifras alineadas. Si la tarjeta se estrecha, la lista pasa debajo.
 */
/**
 * De qué está hecho el patrimonio: una barra con lo que pesa cada parte y, debajo
 * de cada tramo, su nombre y su cifra. Todo en tonos del color de acento, de más a
 * menos intenso, en el orden en que llegan las partes.
 */
const SPLIT_TONES = ["var(--acc)", "color-mix(in oklab, var(--acc) 55%, var(--bg))", "color-mix(in oklab, var(--acc) 28%, var(--bg))"];
function NetSplit({ parts }: { parts: Array<{ label: string; value: number; title?: string }> }) {
  // Las partes a cero en la fecha elegida no salen, pero la barra sí: en una fecha
  // con solo cartera, la cartera la ocupa entera (y nada se mueve al pasar el cursor).
  const live = parts.map((p, i) => ({ ...p, tone: SPLIT_TONES[i]! })).filter((p) => p.value > 0.5);
  // Antes de que hubiera nada, el hueco se conserva (invisible) para que no salte.
  const empty = !live.length;
  const shown = empty ? [{ label: "Cartera", value: 1, tone: SPLIT_TONES[0]!, title: undefined }] : live;
  // Cada etiqueta, bajo su tramo, pero nunca más estrecha que su cifra.
  const cols = shown.map((p) => `minmax(max-content, ${Math.max(1, Math.round(p.value))}fr)`).join(" ");
  return (
    <div className={`mt-4 w-full max-w-[620px] tabular-nums ${empty ? "invisible" : ""}`} aria-hidden={empty || undefined}>
      {/* La barra, siempre proporcional; las etiquetas se acomodan debajo. */}
      <div className="flex h-1.5 gap-[3px]">
        {shown.map((p) => (
          <span key={p.label} className="min-w-[3px] rounded-[3px]" style={{ background: p.tone, flex: `${p.value} 1 0` }} />
        ))}
      </div>
      <div className="mt-2 grid gap-x-[3px]" style={{ gridTemplateColumns: cols }}>
        {shown.map((p, i) => (
          <span key={p.label} className={`flex min-w-0 flex-col gap-0.5 whitespace-nowrap ${i > 0 && i === shown.length - 1 ? "items-end pl-3" : "pr-3"}`} title={p.title}>
            <span className="text-[11.5px] text-mute">{p.label}</span>
            <span className="priv text-[14.5px] font-semibold">{eur(p.value, 0)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function KeyFigures(p: {
  gain: number;
  invested: number;
  unrealized: number;
  cost: number;
  realized: number;
  income: number;
  session: { gainEur: number; pct: number };
  xirr: number | null;
  hidden: boolean;
}) {
  const color = (v: number | null) => (v == null || Math.abs(v) < 0.005 ? undefined : v > 0 ? "var(--up)" : "var(--down)");
  const cashed = p.realized + p.income;
  // La barra solo tiene sentido si las dos partes suman en el mismo sentido.
  const split = p.unrealized >= 0 && cashed >= 0 && p.unrealized + cashed > 0;
  const rows: Array<{ label: string; value: ReactNode; tone: number | null; pre?: string; hint?: string }> = [
    { label: "Última sesión", value: <Money value={p.session.gainEur} signed dim="soft" />, tone: p.session.gainEur, hint: `${pctSigned(p.session.pct, 2)} por los precios de la última sesión` },
    { label: "Aportado neto", value: <Priv><Num value={p.invested} format={(v) => eur(v, 0)} /></Priv>, tone: null, hint: "Lo que has metido menos lo que has sacado, desde el inicio" },
    { label: "Plusvalía latente", value: <Money value={p.unrealized} signed dim="soft" />, tone: p.unrealized, pre: p.cost > 0 ? pctSigned(p.unrealized / p.cost) : undefined, hint: "Lo que ganan (o pierden) las posiciones abiertas; el porcentaje, sobre su coste" },
    {
      label: "Realizado y cobrado",
      value: <Money value={cashed} signed dim="soft" />,
      tone: cashed,
      // El desglose va al pasar el cursor (y no en modo privado).
      hint: p.hidden ? undefined : `Ventas ${eur(p.realized, 0)} · dividendos e intereses ${eur(p.income, 0)}, desde el inicio`,
    },
    { label: "TIR anualizada", value: p.xirr == null ? "—" : <Num value={p.xirr} format={pctSigned} />, tone: p.xirr, hint: p.xirr == null ? "Hace falta más historia para calcularla" : "Rentabilidad anual ponderada por el dinero, desde el inicio" },
  ];
  return (
    <section className="@container card overflow-hidden">
      <div className="grid grid-cols-[minmax(260px,340px)_minmax(0,1fr)] @max-[720px]:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-1.5 border-r border-line px-6 py-5 @max-[720px]:border-r-0 @max-[720px]:border-b">
          <span className="text-[12px] text-mute">Ganancia total</span>
          <span className="text-[34px] leading-[1.1] font-[550] tracking-[-0.02em] whitespace-nowrap" style={{ fontStretch: "106%", color: color(p.gain) }}>
            <Money value={p.gain} signed dim="soft" />
          </span>
          <span className="text-[12.5px] text-ink2">
            sobre <Priv>{eur(p.invested, 0)}</Priv> aportados
            {p.invested > 0 && (
              <>
                {" · "}
                <span style={{ color: color(p.gain) }}>{pctSigned(p.gain / p.invested)}</span>
              </>
            )}
          </span>
          {split && (
            <div className="mt-2 flex h-1.5 gap-[2px] overflow-hidden rounded-[3px]" aria-hidden>
              <span className="bg-up" style={{ flex: p.unrealized }} />
              <span style={{ flex: cashed, background: "color-mix(in oklab, var(--up) 55%, var(--card))" }} />
            </div>
          )}
          <span className="text-[11.5px] text-mute">
            latente <Priv>{eurSigned(p.unrealized, 0)}</Priv> · realizado y cobrado <Priv>{eurSigned(cashed, 0)}</Priv>
          </span>
        </div>
        <div className="grid content-center px-7 py-2 @max-[720px]:px-5" style={{ gridTemplateColumns: "minmax(0,1fr) max-content" }}>
          {rows.map((r, i) => {
            const line = i < rows.length - 1 ? "border-b border-line/60" : "";
            return (
              <div key={r.label} className="contents" title={r.hint}>
                <span className={`truncate py-2.5 text-[12.5px] text-ink2 ${line}`}>{r.label}</span>
                <span className={`py-2 pl-6 text-right text-[16px] font-semibold whitespace-nowrap tabular-nums ${line}`} style={{ color: color(r.tone) }}>
                  {r.pre && <span className="pr-2 text-[12px] font-medium opacity-85">{r.pre}</span>}
                  {r.value}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/** «Qué tienes»: cada posición en su tipo de activo, y el fondo de emergencia aparte. */
function kindItems(d: Derived): TreeItem[] {
  const tl = d.timeline;
  const last = tl.n - 1;
  const items: TreeItem[] = d.positions.map((p) => ({ key: p.asset.id, name: p.asset.name, value: p.valueEur, group: kindLabel(p.asset.kind) }));
  // Solo el fondo de emergencia lleva efectivo: aparece aquí cuando el filtro de cuentas lo incluye.
  for (const [id, series] of tl.cash) {
    const acct = d.accounts.get(id);
    if (!acct || last < 0) continue;
    items.push({ key: `cash|${id}`, name: acct.name, value: series[last]! / d.ledger.market.fx(acct.currency, tl.start + last), group: "Fondo de emergencia" });
  }
  return items;
}

/** «Por divisa»: solo la cartera, cada posición en la divisa en que cotiza. */
const currencyItems = (d: Derived): TreeItem[] => d.positions.map((p) => ({ key: p.asset.id, name: p.asset.name, value: p.valueEur, group: p.asset.currency }));

/**
 * Al abrir la app, la cifra principal cuenta desde el valor que había antes de
 * actualizar precios hasta el nuevo, cuando la animación de arranque descubre los datos.
 */
function useBootCount(target: number): number | null {
  const splash = useApp((s) => s.splash);
  const [value, setValue] = useState<number | null>(null);
  const [from, phase] = [splash?.from ?? null, splash?.phase];
  useEffect(() => {
    if (phase !== "data" || from == null || Math.abs(from - target) < 0.005) return;
    const t0 = performance.now();
    let id = requestAnimationFrame(function tick() {
      const k = Math.min(1, (performance.now() - t0) / 900);
      setValue(k < 1 ? from + (target - from) * (1 - (1 - k) ** 3) : null);
      if (k < 1) id = requestAnimationFrame(tick);
    });
    // Si la cuenta se corta antes de acabar (en el arranque corto la fase de datos dura lo mismo
    // que ella y pasa a «done» antes del último fotograma), la cifra vuelve al dato. Si no, se
    // quedaría fija en un valor intermedio: no seguiría a los precios nuevos ni volvería animada
    // al quitar el cursor del gráfico.
    return () => {
      cancelAnimationFrame(id);
      setValue(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo se lanza al entrar en la fase de datos
  }, [phase]);
  // Mientras la app espera detrás de la carga se enseña el valor anterior; después, la cuenta.
  if (from != null && Math.abs(from - target) >= 0.005 && (phase === "load" || phase === "enter")) return from;
  return value;
}

export function Resumen() {
  // La cartera (sin el fondo de emergencia, que no se invierte) y, aparte, ese fondo.
  const { d, reserve, filtered } = useInvested();
  const range = useApp((s) => s.range);
  const hidden = usePrivate();
  const [, go] = useLocation();
  const [picked, setMode] = useState<Mode>("rent");
  const [hover, setHover] = useState<{ src: number; k: number } | null>(null);
  const tl = d.timeline;
  // Con todas las cuentas a la vista, el Resumen es el del patrimonio: la cartera, el fondo
  // de emergencia y lo que ya es tuyo de los inmuebles. Con cuentas filtradas, solo esas cuentas.
  const homes = useMemo(() => (filtered ? [] : viewProperties(d.state, d.today)), [d.state, filtered, d.today]);
  const withHomes = homes.length > 0;
  /** Hay patrimonio además de la cartera. */
  const net = withHomes || !!reserve;
  const mode: Mode = picked === "pat" && !net ? "valor" : picked;
  // Con qué se compara la rentabilidad: un índice (que se baja sin esperar por él, como mucho
  // una vez al día), uno de los activos de la cartera o nada. Se elige en la leyenda del gráfico.
  const bench = useBenchmark(tl.n ? isoOf(tl.start) : null, d);
  useEffect(() => {
    ensureBenchmark();
  }, [tl.start, d.today]);

  const view = useMemo(() => {
    if (tl.n === 0) return null;
    const to = tl.n - 1;
    const { from } = rangeBase(range, tl, d.today);
    const i0 = Math.max(from, 0);
    const dates = Array.from({ length: to - i0 + 1 }, (_, k) => isoOf(tl.start + i0 + k));
    const invested = netInvested(tl);
    const V = tl.total.subarray(i0);
    const C = invested.subarray(i0);
    return {
      to,
      from,
      i0,
      dates,
      V,
      C,
      // Lo que ya es tuyo de los inmuebles en cada fecha (ceros si no hay ninguno).
      E: equitySeries(homes, dates),
      // El fondo de emergencia en cada fecha. Su serie empieza cuando él, no cuando la cartera.
      R: Float64Array.from(dates, (_, k) => {
        const rt = reserve?.timeline;
        const j = rt ? tl.start + i0 + k - rt.start : -1;
        return rt && j >= 0 && rt.n ? rt.total[Math.min(j, rt.n - 1)]! : 0;
      }),
      invested,
      stats: periodStats(tl, from, to),
      all: periodStats(tl, -1, to),
      // Las cifras clave de debajo del gráfico son de toda la historia: el periodo solo manda arriba.
      totals: totalsIn(d.ledger, d.scope, isoOf(tl.start), d.today),
      ret: returnIndex(d.returns, from, to),
    };
  }, [tl, range, d, homes, reserve]);

  // La geometría del gráfico solo depende del periodo y del modo: el hover no la recalcula.
  const model = useMemo<HeroModel | null>(() => {
    if (!view || view.dates.length < 2) return null;
    const { dates, V, C, E, R, i0, ret } = view;
    const lane = (a: number, b: number) => {
      const g = V[b]! - V[a]! - (C[b]! - C[a]!);
      return { up: Math.max(g, 0), down: Math.max(-g, 0) };
    };
    if (mode === "rent") {
      // returnIndex puede traer un punto menos cuando el periodo empieza con la cartera.
      const off = dates.length - ret.length;
      const shown = dates.slice(off);
      // El índice, sobre las mismas fechas y con la misma base; si no lo hay, la línea sola.
      const index = bench.points && benchmarkReturns(bench.points, shown);
      return lineModel({ dates: shown, values: ret, label: "Rentabilidad acumulada", format: (v) => pctSigned(v / 100, 2), axis: (v) => `${num(v, 0)} %`, zero: true, lane: (a, b) => lane(a + off, b + off), compare: index && bench.label ? { label: bench.label, values: index } : undefined });
    }
    if (mode === "pat") {
      return stackModel({
        dates,
        axis: eurAxis,
        format: (v) => eur(v, 0),
        priv: true,
        series: [
          ...(withHomes ? [{ label: "Inmuebles · lo que ya es tuyo", color: "var(--s8)", values: E }] : []),
          ...(reserve ? [{ label: "Fondo de emergencia", color: "var(--s2)", values: R }] : []),
          { label: "Cartera", color: "var(--acc)", values: V },
        ],
      });
    }
    if (mode === "cuenta") {
      return stackModel({
        dates,
        axis: eurAxis,
        format: (v) => eur(v, 0),
        priv: true,
        lane,
        series: d.state.accounts.filter((a) => tl.byAccount.has(a.id)).map((a) => ({ label: a.name, color: seriesColor(a.color), values: tl.byAccount.get(a.id)!.subarray(i0) })),
      });
    }
    if (mode === "tipo") {
      return stackModel({
        dates,
        axis: eurAxis,
        format: (v) => eur(v, 0),
        priv: true,
        lane,
        series: KIND_ORDER.filter((k) => tl.byKind.has(k)).map((k) => ({ label: kindLabel(k), color: kindColor(k), values: tl.byKind.get(k)!.subarray(i0) })),
      });
    }
    return bandModel({
      dates,
      top: V,
      base: C,
      axis: eurAxis,
      priv: true,
      lane,
      rows: (i): Row[] => [
        { color: "var(--acc)", label: net ? "Valor de la cartera" : "Valor", value: eur(V[i]!) },
        { color: "var(--mute)", label: "Aportado neto", value: eur(C[i]!) },
        { color: "transparent", label: "Ganancia", value: eurSigned(V[i]! - C[i]!) },
      ],
    });
  }, [view, mode, withHomes, net, reserve, d.state.accounts, tl, bench]);

  // «Qué tienes»: todo el patrimonio, con lo que ya es tuyo de cada inmueble y el fondo de emergencia.
  const kinds = useMemo(() => {
    const items = kindItems(d);
    for (const h of homes) if (h.equity > 0) items.push({ key: `home|${h.property.id}`, name: h.property.name, value: h.equity, group: "Inmuebles" });
    for (const [id, series] of reserve?.timeline.byAccount ?? []) {
      const acct = reserve!.accounts.get(id);
      const value = series[series.length - 1] ?? 0;
      if (acct && value > 0) items.push({ key: `reserve|${id}`, name: acct.name, value, group: "Fondo de emergencia" });
    }
    return treeGroups(items);
  }, [d, homes, reserve]);
  // «Por divisa»: solo la cartera. El piso y el fondo de emergencia no dicen nada de en qué divisa inviertes.
  const currencies = useMemo(() => treeGroups(currencyItems(d)), [d]);
  const session = useMemo(() => sessionChange(d.positions), [d.positions]);
  const months = useMemo(() => monthlyReturns(tl), [tl]);
  // De dónde viene la ganancia del periodo elegido: la misma cifra de la cabecera, repartida.
  const sources = useMemo(() => (view ? attribution(d.ledger, d.state, d.scope, tl, view.from, view.to) : null), [d.ledger, d.state, d.scope, tl, view]);

  // Con el cursor sobre el gráfico, la variación de debajo de la cifra es la del periodo
  // hasta ese día, no la del periodo entero: así cuadra con la cifra que se está viendo.
  const hoverAt = view && hover ? Math.min(view.V.length - 1, hover.src + (mode === "rent" ? view.dates.length - view.ret.length : 0)) : -1;
  const until = useMemo(() => (view && hoverAt >= 0 ? periodStats(tl, view.from, view.i0 + hoverAt) : null), [tl, view, hoverAt]);

  // (Antes de cualquier salida anticipada: los hooks han de llamarse siempre en el mismo orden.)
  const counted = useBootCount(tl.n ? tl.total[tl.n - 1]! : 0);
  if (d.state.accounts.length === 0) return <Welcome />;
  if (!view) {
    return (
      <Empty title="Aún no hay operaciones" action={<Btn variant="cta" onClick={() => openDialog({ kind: "tx" })}>Registrar la primera operación</Btn>}>
        En cuanto registres una compra o un ingreso verás aquí la evolución de tu cartera.
      </Empty>
    );
  }

  const { stats, all, totals, invested, to, V, dates } = view;
  // Con el cursor sobre el gráfico, la cifra principal pasa a ser la de esa fecha.
  const at = hoverAt >= 0 ? hoverAt : V.length - 1;
  const shown = until ?? stats;
  const portfolioAt = !hover && counted != null ? counted : V[at]!;
  const homesAt = view.E[at]!;
  const reserveAt = view.R[at]!;
  const unrealized = d.positions.reduce((s, p) => s + p.unrealizedEur, 0);
  const cost = d.positions.reduce((s, p) => s + p.costEur, 0);
  const series = model ? model.rowsAt(hover ? Math.min(hover.k, model.n - 1) : model.n - 1) : [];
  // En «Rentabilidad» la segunda fila de la leyenda es con qué se compara, y su nombre es un
  // desplegable. Está siempre, también sin datos (aún no se han bajado, no llegan tan atrás o
  // no se compara con nada): si no, no habría dónde elegir.
  const comparing = mode === "rent" && series.length > 0;
  const legend = comparing && series.length === 1 ? [...series, { color: "var(--mute)", label: bench.label ?? "Sin comparar", value: bench.label ? "—" : "" }] : series;
  const picker = comparing ? { 1: <BenchPicker value={bench.choice} label={bench.label} assets={d.positions.map((p) => p.asset)} onPick={setBenchmark} /> } : undefined;

  return (
    <div className="screen flex flex-col gap-5">
      <HeaderSlot>
        <Pills
          label="Qué muestra el gráfico"
          value={mode}
          onChange={(m) => {
            setHover(null);
            setMode(m);
          }}
          options={[
            ["rent", "Rentabilidad"],
            ["valor", "Valor y aportado"],
            ...(net ? ([["pat", "Patrimonio"]] as const) : []),
            ["cuenta", "Por cuenta"],
            ["tipo", "Por tipo"],
          ]}
        />
      </HeaderSlot>

      <section className="px-1 pt-2">
        <div className="flex flex-wrap items-end justify-between gap-5">
          <div>
            <div className="text-[12px] text-mute">
              {net ? "Patrimonio neto" : "Valor de la cartera"} · {dateShort(dates[at]!)}
            </div>
            <BigMoney value={portfolioAt + homesAt + reserveAt} snap={hover != null || counted != null} />
            {/* La variación del periodo, pegada a la cifra. Qué mide cada cifra, al pasar el cursor. */}
            <div
              className="mt-1.5 flex min-h-5 flex-wrap items-baseline gap-x-2.5 gap-y-1"
              title="Ganancia y rentabilidad de la cartera en el periodo, sin contar lo que has aportado (rentabilidad ponderada por tiempo). La TIR sí tiene en cuenta cuándo entró cada aportación, y solo se calcula con tres meses o más."
            >
              <span className="inline-flex items-baseline gap-1.5 text-[15px] font-semibold tabular-nums" style={{ color: toneOf(shown.gain) }}>
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden className="self-center" style={{ transform: shown.gain < 0 ? "rotate(180deg)" : undefined }}>
                  <path d="M5 1l4 7H1z" fill="currentColor" />
                </svg>
                <span className="priv">
                  <Num value={shown.gain} format={eurSigned} snap={until != null} />
                </span>
                <span className="font-medium opacity-85" style={{ color: toneOf(shown.twr, 0.00005) }}>
                  <Num value={shown.twr} format={pctSigned} snap={until != null} />
                </span>
              </span>
              <span className="text-[12.5px] text-mute">
                {until ? (
                  view.from < 0 ? "desde el inicio hasta ese día" : `desde el ${dateShort(dates[0]!)} hasta ese día`
                ) : (
                  <>
                    {RANGE_SHORT[range]}
                    {stats.xirr != null && (
                      <>
                        {" · TIR "}
                        <span style={{ color: toneOf(stats.xirr) }}>{pctSigned(stats.xirr)}</span> anual
                      </>
                    )}
                  </>
                )}
              </span>
            </div>
            {net && (
              <NetSplit
                parts={[
                  { label: "Cartera", value: portfolioAt },
                  ...(withHomes ? [{ label: "Inmuebles", value: homesAt }] : []),
                  ...(reserve ? [{ label: "Fondo", value: reserveAt, title: "Fondo de emergencia" }] : []),
                ]}
              />
            )}
          </div>
          <HeroLegend rows={legend} labels={picker} />
        </div>
        <HeroChart
          model={model}
          laneLabel="Ganancia o pérdida de cada tramo, sin contar lo aportado"
          onHover={(src, k) => setHover(src == null || k == null ? null : { src, k })}
          footer={<PeriodPills />}
        />
      </section>

      <KeyFigures
        gain={all.gain}
        invested={invested[to]!}
        unrealized={unrealized}
        cost={cost}
        realized={totals.realizedEur}
        income={totals.dividendsEur + totals.interestEur}
        session={session}
        xirr={all.xirr}
        hidden={hidden}
      />

      <div className="grid gap-5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))" }}>
        <Card title="Qué tienes" aside={<span className="text-mute">todo tu patrimonio</span>}>
          <RepartoRing groups={kinds} />
        </Card>

        <Card title="Por divisa" aside={<span className="text-mute">solo la cartera</span>}>
          <RepartoRing groups={currencies} empty="No hay posiciones abiertas." />
        </Card>

        <DrawdownCard returns={d.returns} start={tl.start} />

        <Card title="Rentabilidad de cada posición" aside={<span className="text-[12px] text-mute">largo = % sobre el coste · grosor = peso en la cartera</span>}>
          {d.positions.length ? (
            <ReturnBars
              rows={d.positions
                .filter((p) => p.unrealizedPct != null)
                .map((p) => ({ key: p.asset.id, name: p.asset.name, ret: p.unrealizedPct!, gain: p.unrealizedEur, weight: p.weight, onClick: () => go(`/activo/${p.asset.id}`) }))}
            />
          ) : (
            <div className="py-6 text-mute">No hay posiciones abiertas.</div>
          )}
        </Card>

        {/* Cinco tarjetas en dos columnas: el mes a mes va solo y a lo ancho, que es el que más lo aprovecha. */}
        <Card
          title="Rentabilidad mes a mes"
          className="col-span-full"
          aside={
            <span className="flex items-center gap-2 text-[11.5px] text-mute" aria-hidden>
              −4 %
              <span className="h-2 w-[120px] rounded-[4px]" style={{ background: "linear-gradient(90deg, color-mix(in oklab, var(--down) 55%, var(--card)), var(--wash) 50%, color-mix(in oklab, var(--up) 55%, var(--card)))" }} />
              +6 %
            </span>
          }
        >
          <MonthHeatmap months={months} />
        </Card>

        {sources && <GainSources data={sources} period={RANGE_SHORT[range]} onOpen={(id) => go(`/activo/${id}`)} />}
      </div>
    </div>
  );
}
