import { Download, History, Search, TriangleAlert, X } from "lucide-react";
import { useMemo, useState } from "react";
import { txsToCsv } from "../../shared/csv.ts";
import { isoOf } from "../../shared/dates.ts";
import type { NTx } from "../../shared/engine/ledger.ts";
import { TX_LABEL, type TxType } from "../../shared/types.ts";
import { FlowColumns, flowLayout, type FlowDot } from "../charts/viz.tsx";
import { grossUpInterests, interestsWithoutTax, rangeBase, restoreTxs, useApp, useDerived } from "../data/store.ts";
import { operationsSheet, saveText, saveXlsx } from "../lib/export.ts";
import { dateShort, eur, eurSigned, money, price, seriesColor, units } from "../lib/format.ts";
import { interestsReviewed, markInterestsReviewed, withholds } from "../lib/retencion.ts";
import { openDialog } from "../ui/dialogs.ts";
import { Btn, Card, Dot, Empty, HeaderSlot, Money, Pills, toast } from "../ui/kit.tsx";
import { useFresh } from "../ui/motion.ts";
import { L, Pager, PeriodPills, THead, TRow, Table, Welcome, usePaged } from "./common.tsx";

type Filter = "all" | "buy" | "sell" | "income" | "cash";
const FILTER: Record<Filter, (t: TxType) => boolean> = {
  all: () => true,
  buy: (t) => t === "buy",
  sell: (t) => t === "sell",
  income: (t) => t === "dividend" || t === "interest",
  cash: (t) => t === "deposit" || t === "withdrawal" || t === "fee",
};
const COLOR: Record<TxType, string> = {
  buy: "var(--acc)",
  sell: "var(--s1)",
  dividend: "var(--up)",
  interest: "var(--up)",
  deposit: "var(--ink2)",
  withdrawal: "var(--ink2)",
  fee: "var(--down)",
  transfer: "var(--mute)",
};
const LEGEND: Array<[string, string]> = [
  ["Compra", "var(--acc)"],
  ["Venta", "var(--s1)"],
  ["Dividendo o interés", "var(--up)"],
  ["Ingreso o retirada", "var(--ink2)"],
  ["Comisión", "var(--down)"],
];
const COLS = "88px 80px minmax(130px,1fr) minmax(150px,1.6fr) 76px 108px 112px 68px 112px";
/** Sin precio ni costes: se ven al abrir la operación. */
const COMPACT = "88px 80px minmax(130px,1fr) minmax(150px,1.6fr) 76px 112px 112px";
const PAGE = 100;

const describeHead = (n: NTx) => `${dateShort(n.tx.date)} · ${TX_LABEL[n.tx.type]}${n.asset ? ` · ${n.asset.name}` : ""}`;
const describe = (n: NTx) => `${describeHead(n)} · ${eurSigned(n.cashEur)}`;

export function Operaciones() {
  const d = useDerived();
  const range = useApp((s) => s.range);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [hot, setHot] = useState<string | null>(null);
  const [pick, setPick] = useState<{ key: string; since: string } | null>(null);
  const fresh = useFresh();
  const [reviewed, setReviewed] = useState(interestsReviewed);
  const untaxed = useMemo(() => (reviewed ? [] : interestsWithoutTax(d.state, withholds)), [d.state, reviewed]);

  const { from } = rangeBase(range, d.timeline, d.today);
  const since = from < 0 ? (d.timeline.n ? isoOf(d.timeline.start) : d.today) : isoOf(d.timeline.start + from + 1);

  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    return d.ledger.ntxs
      .filter((n) => {
        if (d.scope && !d.scope.has(n.tx.accountId) && !(n.tx.toAccountId && d.scope.has(n.tx.toAccountId))) return false;
        if (n.tx.date < since || !FILTER[filter](n.tx.type)) return false;
        if (!t) return true;
        return (
          n.asset?.name.toLowerCase().includes(t) ||
          n.asset?.symbol?.toLowerCase().includes(t) ||
          n.asset?.isin?.toLowerCase().includes(t) ||
          n.account.name.toLowerCase().includes(t) ||
          TX_LABEL[n.tx.type].toLowerCase().includes(t) ||
          n.tx.note.toLowerCase().includes(t)
        );
      })
      .reverse();
  }, [d.ledger, d.scope, q, filter, since]);

  const dots = useMemo<FlowDot[]>(
    () => rows.filter((n) => Math.abs(n.cashEur) >= 0.005).map((n) => ({ key: n.tx.id, date: n.tx.date, amount: n.cashEur, color: COLOR[n.tx.type], label: describe(n), group: TX_LABEL[n.tx.type] })),
    [rows],
  );
  const layout = useMemo(() => flowLayout(dots, since, d.today), [dots, since, d.today]);
  /** Lo que entra y lo que sale en todo el periodo, con el tipo y la búsqueda elegidos. */
  const totals = useMemo(() => layout.cols.reduce((t, c) => ({ in: t.in + c.inTotal, out: t.out + c.outTotal }), { in: 0, out: 0 }), [layout]);

  // Columna del gráfico elegida: la tabla (y lo que se exporta) se queda con sus operaciones.
  // El gráfico sigue entero. Al cambiar de periodo las columnas son otras y la elección se olvida.
  const picked = pick && pick.since === since ? (layout.cols.find((c) => c.key === pick.key) ?? null) : null;
  const shown = useMemo(() => (picked ? rows.filter((n) => n.tx.date >= picked.start && n.tx.date <= picked.end) : rows), [rows, picked?.start, picked?.end]);

  // Por páginas. Se vuelve a la primera al cambiar de filtro, búsqueda, periodo, columna o cuentas; no al editar una operación.
  const paged = usePaged(shown, PAGE, `${q}|${filter}|${since}|${picked?.key ?? ""}|${d.scope ? [...d.scope].join() : ""}`);

  if (d.state.accounts.length === 0) return <Welcome />;

  const hotRow = hot ? rows.find((n) => n.tx.id === hot) : null;
  const exportCsv = async () => {
    const path = await saveText(`numo-operaciones-${d.today}.csv`, txsToCsv(d.state, new Set(shown.map((n) => n.tx.id))));
    if (path) toast(`${shown.length} operaciones exportadas`);
  };
  const exportXlsx = async () => {
    const path = await saveXlsx(`numo-operaciones-${d.today}.xlsx`, [operationsSheet([...shown].reverse(), d.accounts, d.assets)]);
    if (path) toast(`${shown.length} operaciones exportadas`);
  };

  const grossUp = async () => {
    const res = await grossUpInterests(untaxed.map((t) => t.id));
    if (!res.ok) return toast(res.error, { tone: "error" });
    const before = res.value;
    toast(before.length === 1 ? "Interés recalculado con su retención" : `${before.length} intereses recalculados con su retención`, {
      action: { label: "Deshacer", run: () => void restoreTxs(before) },
    });
  };
  const keepUntaxed = () => {
    markInterestsReviewed();
    setReviewed(true);
  };

  return (
    <div className="screen flex flex-col gap-4">
      <HeaderSlot>
        <Pills
          label="Tipo de operación"
          value={filter}
          onChange={setFilter}
          options={[
            ["all", "Todas"],
            ["buy", "Compras"],
            ["sell", "Ventas"],
            ["income", "Rentas"],
            ["cash", "Efectivo"],
          ]}
        />
      </HeaderSlot>

      <div className="flex flex-wrap items-center gap-2.5">
        <label className="flex h-9 w-80 max-w-full items-center gap-2 rounded-full bg-wash px-3.5 text-mute focus-within:outline-2 focus-within:outline-acc">
          <Search size={14} />
          <input className="min-w-0 flex-1 border-0 bg-transparent text-ink outline-0 placeholder:text-mute" placeholder="Buscar por activo, cuenta o tipo" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <span className="text-[12.5px] text-mute">
          {shown.length} {shown.length === 1 ? "operación" : "operaciones"}
        </span>
        {picked && (
          <button
            type="button"
            onClick={() => setPick(null)}
            title="Volver a ver todas las operaciones del periodo"
            className="flex h-7 items-center gap-1.5 rounded-full bg-wash pr-2 pl-3 text-[12.5px] font-medium text-ink transition-colors hover:bg-raised active:scale-[.97]"
          >
            Solo {picked.name}
            <X size={13} className="text-mute" />
          </button>
        )}
        <div className="flex-1" />
        <Btn onClick={() => openDialog({ kind: "history", table: "txs", title: "Historial de las operaciones" })} title="Operaciones añadidas, cambiadas y eliminadas; las borradas se pueden recuperar">
          <History size={13} /> Historial
        </Btn>
        <Btn onClick={exportCsv} disabled={!shown.length} title="Un CSV legible, para una hoja de cálculo">
          <Download size={13} /> CSV
        </Btn>
        <Btn onClick={exportXlsx} disabled={!shown.length} title="Con todos los importes convertidos a EUR">
          <Download size={13} /> Excel
        </Btn>
      </div>

      {untaxed.length > 0 && (
        <div role="status" className="card flex items-start gap-2.5 px-4 py-3 text-[13px]">
          <TriangleAlert size={15} className="mt-0.5 shrink-0 text-acc" />
          <div className="min-w-0 flex-1 text-pretty text-ink2">
            <span className="font-[550] text-ink">{untaxed.length === 1 ? "Un interés está apuntado sin retención." : `${untaxed.length} intereses están apuntados sin retención.`}</span> Se
            guardaron antes de que Numo dedujera el bruto, así que lo que llegó a la cuenta figura como bruto. Al recalcularlos, ese importe pasa a ser lo recibido y se
            deducen el bruto y la retención que regía en su fecha (el 19 % desde 2016), como al apuntar uno nuevo. Lo que ingresaste no cambia.
          </div>
          <div className="flex shrink-0 gap-2">
            <Btn size="sm" onClick={keepUntaxed} title="Si esa cuenta no retenía, déjalos así">
              Están bien así
            </Btn>
            <Btn size="sm" variant="cta" onClick={grossUp}>
              Recalcular
            </Btn>
          </div>
        </div>
      )}

      <Card
        title="Flujo de efectivo"
        note={`${layout.byType ? "cada tramo junta las operaciones de un tipo" : "cada tramo es una operación"}; su altura, el importe · pulsa una columna para ver solo sus operaciones`}
        aside={
          // Lo que entra y sale en todo el periodo (con el tipo elegido); al pasar por una operación, esa operación.
          hotRow ? (
            <span className="truncate text-ink">
              {describeHead(hotRow)} · <span className="priv">{eurSigned(hotRow.cashEur)}</span>
            </span>
          ) : (
            dots.length > 0 && (
              <span className="flex gap-[18px] whitespace-nowrap" title="Suma de todo el periodo, aunque elijas una columna">
                <span>
                  Entra <span className="priv font-semibold text-ink">{eurSigned(totals.in, 0)}</span>
                </span>
                <span>
                  Sale <span className="priv font-semibold text-ink">{eurSigned(-totals.out, 0)}</span>
                </span>
                <span>
                  Neto <span className="priv font-semibold" style={{ color: totals.in - totals.out >= 0 ? "var(--up)" : "var(--ink)" }}>{eurSigned(totals.in - totals.out, 0)}</span>
                </span>
              </span>
            )
          )
        }
      >
        {dots.length ? <FlowColumns dots={dots} from={since} to={d.today} hot={hot} onHover={setHot} picked={picked?.key ?? null} onPick={(key) => setPick(picked?.key === key ? null : { key, since })} /> : <div className="py-10 text-center text-mute">Ninguna operación mueve efectivo en este periodo.</div>}
        <div className="mt-3 flex flex-wrap gap-4 text-[12px] text-ink2">
          {LEGEND.map(([label, color]) => (
            <span key={label} className="flex items-center gap-1.5">
              <span className="size-2 rounded-[2px]" style={{ background: color }} />
              {label}
            </span>
          ))}
        </div>
        <PeriodPills />
      </Card>

      {shown.length === 0 ? (
        <Empty
          title={d.state.txs.length ? "Ninguna operación coincide" : "Aún no hay operaciones"}
          action={!d.state.txs.length && <Btn variant="cta" onClick={() => openDialog({ kind: "tx" })}>Registrar la primera operación</Btn>}
        >
          {picked ? `En ${picked.name} no hay operaciones con este filtro. Pulsa «Solo ${picked.name}» para volver a verlas todas.` : d.state.txs.length ? "Prueba con otro periodo, otro tipo u otro texto de búsqueda." : "Pulsa N en cualquier momento para registrar una operación."}
        </Empty>
      ) : (
        <section ref={paged.anchor} className="card overflow-hidden scroll-mt-4" onMouseLeave={() => setHot(null)}>
          <Table cols={COLS} compact={COMPACT} minWidth={1000}>
            <THead>
              <L>Fecha</L>
              <L>Tipo</L>
              <L>Cuenta</L>
              <L>Activo</L>
              <span>Unidades</span>
              <span className="opt">Precio</span>
              <span>Importe</span>
              <span className="opt">Costes</span>
              <span>Efecto en EUR</span>
            </THead>
            {paged.rows.map((n) => {
              const { tx } = n;
              const trade = tx.type === "buy" || tx.type === "sell";
              const gross = trade ? (tx.quantity ?? 0) * (tx.price ?? 0) : (tx.amount ?? 0);
              const costs = n.feeEur + n.taxSourceEur + n.taxHomeEur;
              const to = tx.type === "transfer" ? [tx.toAccountId && d.accounts.get(tx.toAccountId)?.name, tx.toAssetId && d.assets.get(tx.toAssetId)?.name].filter(Boolean).join(" · ") : "";
              return (
                <TRow key={tx.id} fresh={fresh.has(tx.id)} onClick={() => openDialog({ kind: "tx", tx })} onMouseEnter={() => setHot(tx.id)} linked={hot === tx.id}>
                  <L className="text-ink2">{dateShort(tx.date)}</L>
                  <L className="font-medium" >
                    <span style={{ color: tx.type === "buy" || tx.type === "transfer" ? undefined : COLOR[tx.type] }}>{TX_LABEL[tx.type]}</span>
                  </L>
                  <L className="flex items-center gap-[7px]">
                    <Dot color={seriesColor(n.account.color)} />
                    <span className="truncate">{n.account.name}</span>
                  </L>
                  <L className="truncate font-medium">
                    {n.asset?.name ?? <span className="font-normal text-mute">{tx.note || "—"}</span>}
                    {to && <span className="font-normal text-mute"> → {to}</span>}
                  </L>
                  <span className="priv">{tx.quantity != null ? units(tx.quantity) : ""}</span>
                  <span className="opt text-ink2">{tx.price != null ? price(tx.price, tx.currency) : ""}</span>
                  <span className="priv">{tx.type === "transfer" ? "" : money(gross, tx.currency)}</span>
                  <span className="opt priv text-mute" title={n.taxSourceEur + n.taxHomeEur ? "Comisión y retenciones" : "Comisión"}>
                    {costs ? eur(costs) : ""}
                  </span>
                  <span className="font-semibold" style={{ color: n.cashEur > 0.005 ? "var(--up)" : undefined }}>
                    {tx.type === "transfer" && !n.cashEur ? <span className="font-normal text-mute">sin efecto</span> : <Money value={n.cashEur} signed dim="soft" />}
                  </span>
                </TRow>
              );
            })}
          </Table>
          <Pager paged={paged} noun="operaciones" />
        </section>
      )}
    </div>
  );
}
