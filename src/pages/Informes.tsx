import { ChevronDown, Download, Lock, LockOpen, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { dayNum } from "../../shared/dates.ts";
import { buildYearReport, lossCarryover, taxYearBases, yearsWithActivity, type GainRow } from "../../shared/engine/reports.ts";
import { ASSET_KIND_LABEL, TX_LABEL } from "../../shared/types.ts";
import { LotsTimeline, SplitBar, type LotBar } from "../charts/viz.tsx";
import { closeYear, derive, isExample, reopenYear, useApp, useClosing, useDerived, useForeign } from "../data/store.ts";
import { archiveXlsx, cashSheet, gainsSheet, holdingsSheet, incomeSheet, operationsSheet, saveCsv, saveXlsx, summarySheet, txsOfYear, type Sheet } from "../lib/export.ts";
import { dateNumeric, dateShort, eur, eurSigned, fxRate, money, num, price, units } from "../lib/format.ts";
import { openDialog } from "../ui/dialogs.ts";
import { Btn, Card, HeaderSlot, Kpi, Kpis, Money, Pills, Priv, Tag, toast, toneOf } from "../ui/kit.tsx";
import { L, LedgerIssues, TFoot, THead, TRow, Table, Welcome } from "./common.tsx";
import { ForeignBanner, ForeignTab } from "./ForeignTab.tsx";

type Tab = "pat" | "div" | "pos" | "ext";

/**
 * Una barra por venta, juntando los lotes que consume (una venta de un fondo con
 * aportación mensual se lleva decenas): desde la compra más antigua hasta la venta.
 */
function salesBars(gains: GainRow[]): LotBar[] {
  const bySale = new Map<string, GainRow[]>();
  for (const g of gains) if (g.acqDate) bySale.set(g.sellTxId, [...(bySale.get(g.sellTxId) ?? []), g]);
  return [...bySale.entries()].map(([id, lots]) => {
    const first = lots.reduce((m, g) => (g.acqDate! < m ? g.acqDate! : m), lots[0]!.acqDate!);
    const sold = lots[0]!.sellDate;
    const qty = lots.reduce((s, g) => s + g.qty, 0);
    const gain = lots.reduce((s, g) => s + g.gainEur, 0);
    const days = dayNum(sold) - dayNum(first);
    return {
      key: id,
      name: lots[0]!.asset.name,
      from: first,
      to: sold,
      detail: `${units(qty)} uds · ${lots.length === 1 ? `${num(days, 0)} días` : `${lots.length} lotes`}`,
      result: eurSigned(gain),
      gain,
    };
  });
}

export function Informes() {
  const d = useDerived();
  const scopeIds = useApp((s) => s.scope);
  const years = useMemo(() => yearsWithActivity(d.state, d.today), [d.state, d.today]);
  const [year, setYear] = useState(() => {
    // Por defecto el último ejercicio cerrado, que es el que se declara.
    const current = +d.today.slice(0, 4);
    return years.find((y) => y < current) ?? years[0] ?? current;
  });
  const [tab, setTab] = useState<Tab>("pat");
  const rep = useMemo(() => buildYearReport(d.ledger, d.state, d.timeline, d.scope, year, d.today), [d, year]);

  const foreign = useForeign(year);
  const closing = useClosing(year);
  const [closingBusy, setClosingBusy] = useState(false);
  const carry = useMemo(() => lossCarryover(taxYearBases(d.ledger, d.scope)).find((y) => y.year === year), [d.ledger, d.scope, year]);

  if (d.state.accounts.length === 0) return <Welcome />;

  const t = rep.totals;
  const scopeLabel = scopeIds ? d.state.accounts.filter((a) => scopeIds.includes(a.id)).map((a) => a.name).join(", ") : "Todas las cuentas";
  const ops = txsOfYear(d.ledger, d.scope, year);
  const sheets = (): Sheet[] => [summarySheet(rep, scopeLabel), gainsSheet(rep), incomeSheet(rep), holdingsSheet(rep), cashSheet(rep), operationsSheet(ops, d.accounts, d.assets)];
  const closed = rep.asOf.endsWith("-12-31");
  const review = rep.gains.filter((g) => g.review).length;
  const gross = t.dividendsGrossEur + t.interestGrossEur;

  // Cerrar (o actualizar el cierre) guarda las cifras de todas las cuentas y deja el
  // informe en Excel en la carpeta de la nube, si este equipo tiene una.
  const close = async (update: boolean) => {
    setClosingBusy(true);
    const res = await closeYear(year);
    if (!res.ok) {
      setClosingBusy(false);
      return toast(res.error, { tone: "error" });
    }
    let where: string | null = null;
    let problem: string | null = null;
    try {
      const all = derive(d.state, null);
      const full = buildYearReport(all.ledger, all.state, all.timeline, null, year, all.today);
      const book = [summarySheet(full, "Todas las cuentas"), gainsSheet(full), incomeSheet(full), holdingsSheet(full), cashSheet(full), operationsSheet(txsOfYear(all.ledger, null, year), all.accounts, all.assets)];
      where = isExample() ? null : await archiveXlsx(`numo-informe-${year}.xlsx`, book);
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    }
    setClosingBusy(false);
    if (problem) return toast(`Ejercicio ${year} ${update ? "actualizado" : "cerrado"}, pero el informe no se pudo guardar en tu carpeta: ${problem}`, { tone: "error" });
    toast(`Ejercicio ${year} ${update ? "actualizado con las cifras de hoy" : "cerrado"}${where ? ". Su informe queda en tu carpeta de Numo, en «ejercicios»" : ""}`);
  };
  const reopen = async () => {
    const res = await reopenYear(year);
    toast(res.ok ? `Ejercicio ${year} reabierto` : res.error, res.ok ? {} : { tone: "error" });
  };

  const excel = async () => {
    const path = await saveXlsx(`numo-informe-${year}.xlsx`, sheets());
    if (path) toast(`Informe ${year} guardado`);
  };
  const CsvLink = ({ sheet, slug }: { sheet: () => Sheet; slug: string }) => (
    <button
      type="button"
      className="flex items-center gap-[5px] text-[12px] text-mute hover:text-ink"
      onClick={async () => {
        const path = await saveCsv(`numo-${slug}-${year}.csv`, sheet().rows);
        if (path) toast("Archivo guardado");
      }}
    >
      <Download size={12} /> CSV
    </button>
  );

  return (
    <div className="screen flex flex-col gap-5">
      <HeaderSlot>
        <Pills
          label="Qué tabla se muestra"
          value={tab}
          onChange={setTab}
          options={[
            ["pat", "Ganancias y pérdidas"],
            ["div", "Dividendos e intereses"],
            ["pos", "Posiciones y efectivo"],
            ["ext", "Bienes en el extranjero"],
          ]}
        />
      </HeaderSlot>

      <section className="flex flex-wrap items-end justify-between gap-5 px-1 pt-2">
        <div className="max-w-[640px]">
          <div className="text-[12px] text-mute">Ejercicio fiscal</div>
          <div className="flex items-center gap-3">
            <span className="text-[54px] leading-[1.05] font-medium tracking-[-0.02em]" style={{ fontStretch: "108%" }}>
              {year}
            </span>
            {/* El selector nativo va encima del botón, invisible: se abre al pulsarlo. */}
            <span className="relative grid size-[30px] place-items-center rounded-full border border-line2 text-mute hover:bg-wash">
              <ChevronDown size={14} />
              <select className="absolute inset-0 cursor-pointer opacity-0" value={year} onChange={(e) => setYear(+e.target.value)} aria-label="Ejercicio">
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </span>
          </div>
          <div className="mt-2 text-pretty text-ink2">
            {scopeLabel}. Todo en EUR al cambio de cada operación; las ventas se emparejan con sus compras por FIFO, juntando todas tus cuentas para un mismo valor.
            {!closed && " El año no ha terminado: posiciones y efectivo son los de hoy."}
          </div>
          {closing.closing && (
            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] text-ink2">
              <Tag>
                <Lock size={11} className="mr-1 inline-block align-[-1px]" />
                Cerrado el {dateShort(closing.closing.closedAt.slice(0, 10))}
              </Tag>
              <span>Sus operaciones avisan antes de cambiarse.</span>
              <button type="button" className="underline decoration-line2 underline-offset-2 hover:text-ink" onClick={() => void reopen()}>
                Reabrir
              </button>
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {closing.finished && !closing.closing && (
            <Btn onClick={() => void close(false)} disabled={closingBusy} title={`Guarda las cifras de ${year} tal como están hoy y avisa si algo las cambia después. Se puede reabrir.`}>
              <Lock size={14} /> {closingBusy ? "Cerrando…" : "Cerrar ejercicio"}
            </Btn>
          )}
          <Btn onClick={excel}>
            <Download size={14} /> Descargar informe en Excel
          </Btn>
        </div>
      </section>

      <LedgerIssues d={d} />
      {closing.closing && closing.drift && (
        <Card title={`Las cifras de ${year} ya no son las del cierre`} note={`cerrado el ${dateShort(closing.closing.closedAt.slice(0, 10))} · con todas las cuentas`}>
          <div className="grid gap-x-10 gap-y-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}>
            {closing.drift.totals.length > 0 && (
              <div className="grid content-start gap-1.5 text-[13px]">
                {closing.drift.totals.map((t) => (
                  <div key={t.key} className="flex items-baseline justify-between gap-4">
                    <span className="text-ink2">{t.label}</span>
                    <span className="priv num whitespace-nowrap">
                      <span className="text-mute">{eur(t.was)} →</span> <span className="font-semibold">{eur(t.now)}</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
            {closing.drift.lines.length > 0 && (
              <div className="grid content-start gap-1.5 text-[13px]">
                {closing.drift.lines.slice(0, 8).map((l, i) => (
                  <div key={i} className="flex items-baseline justify-between gap-4">
                    <span className="min-w-0 truncate text-ink2">
                      {l.change === "added" ? "Nueva: " : l.change === "removed" ? "Ya no está: " : ""}
                      {l.kind === "gain" ? "venta de " : ""}
                      <span className="text-ink">{l.name}</span> · {dateShort(l.date)}
                    </span>
                    <span className="priv num whitespace-nowrap">
                      {l.was != null && <span className="text-mute">{l.kind === "gain" ? eurSigned(l.was) : eur(l.was)}</span>}
                      {l.was != null && l.now != null && <span className="text-mute"> → </span>}
                      {l.now != null && <span className="font-semibold">{l.kind === "gain" ? eurSigned(l.now) : eur(l.now)}</span>}
                    </span>
                  </div>
                ))}
                {closing.drift.lines.length > 8 && <div className="text-mute">y {closing.drift.lines.length - 8} líneas más</div>}
              </div>
            )}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Btn size="sm" onClick={() => openDialog({ kind: "history" })}>
              Ver el historial de cambios
            </Btn>
            <Btn size="sm" onClick={() => void close(true)} disabled={closingBusy}>
              <Lock size={13} /> Dar por buenas las cifras de hoy
            </Btn>
            <Btn size="sm" variant="ghost" onClick={() => void reopen()}>
              <LockOpen size={13} /> Reabrir el ejercicio
            </Btn>
          </div>
          <p className="mt-3 text-[12px] text-pretty text-mute">
            Al cerrar se guardaron las ventas y los cobros de {year} con sus importes. Algo los ha cambiado desde entonces: una operación editada o una versión nueva de Numo que
            calcula distinto. Si el cambio es correcto, da por buenas las cifras de hoy; si no, el historial dice qué se tocó y permite deshacerlo.
          </p>
        </Card>
      )}
      <ForeignBanner year={year} statuses={foreign} onOpen={tab === "ext" ? undefined : () => setTab("ext")} />

      {tab === "ext" && <ForeignTab year={year} statuses={foreign} />}

      {tab !== "ext" && (
        <Kpis>
          <Kpi label="Resultado de ventas" note={<>ganancias <Priv>{eur(t.gainsEur, 0)}</Priv> · pérdidas <Priv>{eur(t.lossesEur, 0)}</Priv></>} tone={t.netGainEur}>
            <Money value={t.netGainEur} signed dim="soft" />
          </Kpi>
          <Kpi label="Dividendos brutos">
            <Money value={t.dividendsGrossEur} dim="soft" />
          </Kpi>
          <Kpi label="Intereses brutos">
            <Money value={t.interestGrossEur} dim="soft" />
          </Kpi>
          <Kpi label="Retenciones" note={<>origen <Priv>{eur(t.taxSourceEur)}</Priv> · España <Priv>{eur(t.taxHomeEur)}</Priv></>}>
            <Money value={t.taxSourceEur + t.taxHomeEur} dim="soft" />
          </Kpi>
          <Kpi label="Otros gastos" note={<>compraventa <Priv>{eur(t.tradeFeesEur)}</Priv>, ya en cada venta</>}>
            <Money value={t.feesEur} dim="soft" />
          </Kpi>
        </Kpis>
      )}

      {tab === "pat" && (
        <>
          <Card title={`Lo vendido en ${year}`} note="cada venta, desde la compra más antigua que consume hasta que se vendió">
            <LotsTimeline year={year} lots={salesBars(rep.gains)} />
          </Card>

          <Card title="Ganancias y pérdidas patrimoniales" aside={<CsvLink sheet={() => gainsSheet(rep)} slug="ganancias" />} pad={false} className="overflow-hidden">
            {rep.gains.length === 0 ? (
              <div className="px-5 pb-5 text-mute">No hubo ventas en {year}.</div>
            ) : (
              <Table cols="minmax(190px,1.6fr) 120px 60px 88px 112px 88px 112px 112px" compact="minmax(190px,1.6fr) 60px 88px 112px 88px 112px 112px" minWidth={1000}>
                <THead>
                  <L>Activo</L>
                  <L className="opt">Cuenta</L>
                  <span>Unidades</span>
                  <span>Adquisición</span>
                  <span>Valor de adquisición</span>
                  <span>Transmisión</span>
                  <span>Valor de transmisión</span>
                  <span>Ganancia o pérdida</span>
                </THead>
                {rep.gains.map((g, i) => (
                  <TRow key={i}>
                    <L>
                      <div className="flex items-center gap-2">
                        <span className="truncate font-[550]">{g.asset.name}</span>
                        {g.review && (
                          <span title="Pérdida con una compra cercana del mismo valor: revisa si es compensable">
                            <Tag tone="warn">Revisar recompra</Tag>
                          </span>
                        )}
                      </div>
                      <div className="selectable text-[11.5px] text-mute">{[g.asset.isin, ASSET_KIND_LABEL[g.asset.kind]].filter(Boolean).join(" · ")}</div>
                    </L>
                    <L className="opt truncate">{g.account.name}</L>
                    <span className="priv">{units(g.qty)}</span>
                    <span className="text-ink2">{g.acqDate ? dateNumeric(g.acqDate) : <span className="text-acc">sin compra</span>}</span>
                    <span className="priv">{eur(g.acqValueEur)}</span>
                    <span className="text-ink2">{dateNumeric(g.sellDate)}</span>
                    <span className="priv">{eur(g.saleValueEur)}</span>
                    <span className="priv font-semibold" style={{ color: toneOf(g.gainEur) }}>
                      {eurSigned(g.gainEur)}
                    </span>
                  </TRow>
                ))}
                <TFoot>
                  <L>Total</L>
                  <span className="opt" />
                  <span />
                  <span />
                  <span className="priv">{eur(t.acqValueEur)}</span>
                  <span />
                  <span className="priv">{eur(t.saleValueEur)}</span>
                  <span className="priv" style={{ color: toneOf(t.netGainEur) }}>
                    {eurSigned(t.netGainEur)}
                  </span>
                </TFoot>
              </Table>
            )}
          </Card>
          {carry && (carry.pendingInEur > 0 || carry.offsetByIncomeEur > 0 || carry.pendingOut.length > 0 || carry.expiredEur > 0) && (
            <Card title="Pérdidas pendientes de compensar" note="orientativo, con lo registrado aquí">
              <div className="grid gap-x-8 gap-y-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))" }}>
                <div>
                  <div className="text-[12px] text-mute">Venían de años anteriores</div>
                  <div className="priv mt-0.5 text-[18px] font-[550]">{eur(carry.pendingInEur)}</div>
                </div>
                <div>
                  <div className="text-[12px] text-mute">Se compensan en {year}</div>
                  <div className="priv mt-0.5 text-[18px] font-[550]">{eur(carry.usedEur + carry.offsetByIncomeEur)}</div>
                  {carry.offsetByIncomeEur > 0 && (
                    <div className="text-[11.5px] text-mute">
                      <Priv>{eur(carry.offsetByIncomeEur)}</Priv> de la pérdida del año, con dividendos e intereses
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-[12px] text-mute">Quedan para los siguientes</div>
                  <div className="priv mt-0.5 text-[18px] font-[550]">{eur(carry.pendingOut.reduce((s, p) => s + p.lossEur, 0))}</div>
                  {carry.pendingOut.map((p) => (
                    <div key={p.year} className="text-[11.5px] text-mute">
                      de {p.year}: <Priv>{eur(p.lossEur)}</Priv> · hasta {p.until}
                    </div>
                  ))}
                </div>
                {carry.expiredEur > 0 && (
                  <div>
                    <div className="text-[12px] text-mute">Caducan sin compensar</div>
                    <div className="priv mt-0.5 text-[18px] font-[550] text-acc">{eur(carry.expiredEur)}</div>
                  </div>
                )}
              </div>
              <p className="mt-3.5 text-[12px] text-pretty text-mute">
                La pérdida de un año se compensa primero con el 25 % de los dividendos e intereses de ese año, y el resto con las ganancias de los cuatro siguientes, empezando por la más antigua. Solo cuenta lo
                registrado en Numo{scopeIds ? " y en las cuentas seleccionadas" : ""}: no conoce pérdidas anteriores ni de otras cuentas, y no sustituye a tu declaración.
              </p>
            </Card>
          )}
          {review > 0 && (
            <p className="-mt-2 flex max-w-3xl items-start gap-2 px-1 text-[12.5px] text-ink2">
              <TriangleAlert size={14} className="mt-0.5 shrink-0 text-acc" />
              <span>
                {review === 1 ? "Una pérdida tiene" : `${review} pérdidas tienen`} una compra del mismo valor dentro del plazo de recompra (2 meses en cotizados, 12 en fondos). Es un aviso
                orientativo: Numo no decide si la pérdida es compensable ni ajusta el coste.
              </span>
            </p>
          )}
        </>
      )}

      {tab === "div" && (
        <>
          {gross > 0 && (
            <Card title="Del bruto al neto" aside={<span><Priv>{eur(gross)}</Priv> brutos</span>}>
              <SplitBar
                parts={[
                  { key: "net", label: "Cobrado neto", value: Math.max(0, t.incomeNetEur), color: "var(--acc)", display: eur(t.incomeNetEur) },
                  { key: "home", label: "Retención en España", value: t.taxHomeEur, color: "color-mix(in oklab, var(--down) 70%, var(--card))", display: eur(t.taxHomeEur) },
                  { key: "src", label: "Retención en origen", value: t.taxSourceEur, color: "color-mix(in oklab, var(--down) 38%, var(--card))", display: eur(t.taxSourceEur) },
                ]}
              />
            </Card>
          )}
          <Card title="Dividendos e intereses" aside={<CsvLink sheet={() => incomeSheet(rep)} slug="rendimientos" />} pad={false} className="overflow-hidden">
            {rep.income.length === 0 ? (
              <div className="px-5 pb-5 text-mute">No hubo cobros en {year}.</div>
            ) : (
              <Table cols="96px minmax(240px,2fr) 44px 110px 76px 84px 84px 90px 90px" compact="96px minmax(240px,2fr) 44px 84px 84px 90px 90px" minWidth={1000}>
                <THead>
                  <L>Fecha</L>
                  <L>Concepto</L>
                  <L>País</L>
                  <span className="opt">Bruto en divisa</span>
                  <span className="opt">Cambio</span>
                  <span>Bruto</span>
                  <span>Ret. origen</span>
                  <span>Ret. España</span>
                  <span>Neto</span>
                </THead>
                {rep.income.map((r) => (
                  <TRow key={r.txId}>
                    <L className="text-ink2">{dateShort(r.date)}</L>
                    <L className="truncate">
                      <span className="font-medium">{r.asset?.name ?? TX_LABEL[r.type]}</span> <span className="text-mute">· {r.account.name}</span>
                    </L>
                    <L className="text-ink2">{r.country || "—"}</L>
                    <span className="opt priv">{r.currency === "EUR" ? "" : money(r.grossNative, r.currency)}</span>
                    <span className="opt text-mute">{r.currency === "EUR" ? "" : fxRate(r.fxRate)}</span>
                    <span className="priv">{eur(r.grossEur)}</span>
                    <span className="priv text-mute">{r.taxSourceEur ? eur(r.taxSourceEur) : ""}</span>
                    <span className="priv text-mute">{r.taxHomeEur ? eur(r.taxHomeEur) : ""}</span>
                    <span className="priv font-semibold">{eur(r.netEur)}</span>
                  </TRow>
                ))}
                <TFoot>
                  <L>Total</L>
                  <span />
                  <span />
                  <span className="opt" />
                  <span className="opt" />
                  <span className="priv">{eur(gross)}</span>
                  <span className="priv">{eur(t.taxSourceEur)}</span>
                  <span className="priv">{eur(t.taxHomeEur)}</span>
                  <span className="priv">{eur(t.incomeNetEur)}</span>
                </TFoot>
              </Table>
            )}
          </Card>
        </>
      )}

      {tab === "pos" && (
        <>
          <Card title={`Posiciones a ${dateShort(rep.asOf)}`} aside={<CsvLink sheet={() => holdingsSheet(rep)} slug="posiciones" />} pad={false} className="overflow-hidden">
            {rep.holdings.length === 0 ? (
              <div className="px-5 pb-5 text-mute">No había posiciones abiertas.</div>
            ) : (
              <Table cols="150px minmax(220px,2fr) 44px 110px 130px 80px 130px" compact="150px minmax(220px,2fr) 44px 110px 130px 130px" minWidth={940}>
                <THead>
                  <L>Cuenta</L>
                  <L>Activo</L>
                  <L>País</L>
                  <span>Unidades</span>
                  <span>Precio</span>
                  <span className="opt">Cambio</span>
                  <span>Valor</span>
                </THead>
                {rep.holdings.map((h, i) => (
                  <TRow key={i}>
                    <L className="truncate">{h.account.name}</L>
                    <L>
                      <div className="truncate font-[550]">{h.asset.name}</div>
                      {h.asset.isin && <div className="selectable text-[11.5px] text-mute">{h.asset.isin}</div>}
                    </L>
                    <L className="text-ink2">{h.country || "—"}</L>
                    <span className="priv">{units(h.qty)}</span>
                    <span className="text-ink2">{h.price == null ? <span className="text-acc">sin precio</span> : price(h.price, h.currency)}</span>
                    <span className="opt text-mute">{h.currency === "EUR" ? "" : fxRate(h.fxRate)}</span>
                    <span className="priv font-semibold">{eur(h.valueEur)}</span>
                  </TRow>
                ))}
                <TFoot>
                  <L>Total</L>
                  <span />
                  <span />
                  <span />
                  <span />
                  <span className="opt" />
                  <span className="priv">{eur(t.holdingsEur)}</span>
                </TFoot>
              </Table>
            )}
          </Card>

          {rep.cash.length > 0 && (
            <Card title={`Efectivo a ${dateShort(rep.asOf)}`} aside={<CsvLink sheet={() => cashSheet(rep)} slug="efectivo" />} pad={false} className="overflow-hidden">
              <Table cols="minmax(160px,1.4fr) minmax(140px,1fr) 150px 140px 200px" minWidth={860}>
                <THead>
                  <L>Cuenta</L>
                  <L>Entidad</L>
                  <span>Saldo</span>
                  <span>Saldo en EUR</span>
                  <span>Saldo medio del 4.º trimestre</span>
                </THead>
                {rep.cash.map((c) => (
                  <TRow key={c.account.id}>
                    <L className="truncate font-[550]">{c.account.name}</L>
                    <L className="truncate text-ink2">{c.account.institution}</L>
                    <span className="priv">{money(c.balance, c.account.currency)}</span>
                    <span className="priv">{eur(c.balanceEur)}</span>
                    <span className="priv">{eur(c.avgQ4Eur)}</span>
                  </TRow>
                ))}
              </Table>
            </Card>
          )}

          <Card title={`Extracto de operaciones de ${year}`} aside={<CsvLink sheet={() => operationsSheet(ops, d.accounts, d.assets)} slug="operaciones" />}>
            <p className="text-ink2">
              {ops.length} {ops.length === 1 ? "operación" : "operaciones"}. El detalle completo va en la hoja «Operaciones» del Excel y en el CSV, con cada importe convertido a EUR.
            </p>
          </Card>
        </>
      )}
    </div>
  );
}
