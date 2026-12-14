import { useState } from "react";
import type { Attribution, AttributionRow } from "../../shared/engine/attribution.ts";
import { eurSigned } from "../lib/format.ts";
import { Card, Money, Priv, toneOf } from "../ui/kit.tsx";
import { L, TFoot, THead, TRow, Table } from "./common.tsx";

// «De dónde viene la ganancia» (Resumen): la ganancia del periodo elegido arriba,
// repartida en precio, divisa, cobrado y comisiones. A la izquierda, la cuenta
// paso a paso (cada barra empieza donde acaba la anterior); a la derecha, lo que
// ha puesto o quitado cada posición. Las cuentas están en
// `shared/engine/attribution.ts`.

/** Con muchas posiciones se ven las que más suman y las que más restan; el resto, al pedirlo. */
const TOP = 6;
const BOTTOM = 3;

type Step = { label: string; value: number; hint: string };

/** La cascada: cada causa parte de donde dejó la ganancia la anterior, y la última barra es el total. */
function Cascade({ data }: { data: Attribution }) {
  const steps: Step[] = [
    { label: "Precio", value: data.priceEur, hint: "Lo que han subido o bajado los activos en su propia divisa" },
    { label: "Divisa", value: data.fxEur, hint: "Lo que ha puesto o quitado el cambio frente al euro" },
    { label: "Dividendos e intereses", value: data.incomeEur, hint: "Lo cobrado, ya sin retenciones" },
    { label: "Comisiones", value: data.feesEur, hint: "De compraventa, traspaso y custodia" },
  ];
  // Dónde empieza y acaba cada barra, y entre qué extremos se dibujan todas.
  let run = 0;
  const spans = steps.map((s) => {
    const from = run;
    run += s.value;
    return [Math.min(from, run), Math.max(from, run)] as const;
  });
  const lo = Math.min(0, ...spans.map((s) => s[0]));
  const hi = Math.max(0, ...spans.map((s) => s[1]));
  const width = hi - lo || 1;
  const at = (v: number) => ((v - lo) / width) * 100;
  const zero = at(0);

  const row = (label: string, value: number, span: readonly [number, number], color: string, hint: string, strong = false) => (
    <div key={label} className="grid items-center gap-x-3 py-[5px]" style={{ gridTemplateColumns: "minmax(0,150px) minmax(60px,1fr) max-content" }} title={hint}>
      <span className={`truncate text-[12.5px] ${strong ? "font-semibold" : "text-ink2"}`}>{label}</span>
      <div className="relative h-3">
        <div className="absolute inset-y-[-5px] border-l border-line2" style={{ left: `${zero}%` }} />
        {Math.abs(value) >= 0.005 && (
          <div className="absolute inset-y-0 min-w-[3px] rounded-[3px] transition-[left,width] duration-500" style={{ left: `${at(span[0])}%`, width: `${at(span[1]) - at(span[0])}%`, background: color }} />
        )}
      </div>
      <span className="min-w-[92px] text-right text-[13.5px] font-semibold whitespace-nowrap tabular-nums" style={{ color: strong ? undefined : toneOf(value) }}>
        {Math.abs(value) < 0.005 ? <span className="font-normal text-mute">—</span> : <Money value={value} signed dim="soft" />}
      </span>
    </div>
  );

  return (
    <div>
      {steps.map((s, i) => row(s.label, s.value, spans[i]!, s.value >= 0 ? "var(--up)" : "var(--down)", s.hint))}
      <div className="my-1.5 border-t border-line2" />
      {row("Ganancia", data.totalEur, [Math.min(0, data.totalEur), Math.max(0, data.totalEur)], "var(--acc)", "La ganancia del periodo: lo que ha variado el valor, descontando lo aportado", true)}
      <p className="mt-3 text-[12px] text-pretty text-mute">
        Precio es lo que han subido o bajado los activos en su propia divisa; Divisa, lo que ha puesto o quitado el cambio frente al euro. Un fondo o un ETF que cotiza en euros no tiene efecto divisa, aunque invierta fuera: ahí el
        cambio llega ya dentro del precio.
      </p>
    </div>
  );
}

const Cell = ({ value, strong }: { value: number; strong?: boolean }) =>
  Math.abs(value) < 0.005 ? (
    <span className="text-mute">—</span>
  ) : (
    <span className={`priv ${strong ? "font-semibold" : "text-ink2"}`} style={strong ? { color: toneOf(value) } : undefined}>
      {eurSigned(value)}
    </span>
  );

export function GainSources({ data, period, onOpen }: { data: Attribution; period: string; onOpen: (assetId: string) => void }) {
  const [all, setAll] = useState(false);
  const cut = !all && data.rows.length > TOP + BOTTOM + 2;
  const shown: Array<AttributionRow | null> = cut ? [...data.rows.slice(0, TOP), null, ...data.rows.slice(-BOTTOM)] : data.rows;
  return (
    <Card
      title="De dónde viene la ganancia"
      className="col-span-full"
      aside={
        <span>
          {period} ·{" "}
          <Priv>
            <span style={{ color: toneOf(data.totalEur) }}>{eurSigned(data.totalEur)}</span>
          </Priv>
        </span>
      }
    >
      {data.rows.length === 0 ? (
        <div className="py-6 text-mute">En este periodo no hay ganancia ni pérdida que repartir.</div>
      ) : (
        <div className="flex flex-wrap items-start gap-x-9 gap-y-6">
          <div className="min-w-0 flex-[1_1_330px]">
            <Cascade data={data} />
          </div>
          {/* La tabla se queda con el sitio que sobre: así caben sus columnas en la ventana habitual. */}
          <div className="-mx-5 min-w-0 flex-[999_1_530px]">
            <Table cols="minmax(150px,1.6fr) 100px 100px 100px 100px 108px" compact="minmax(140px,1.6fr) 100px 100px 108px" minWidth={640}>
              <THead>
                <L>Posición</L>
                <span>Precio</span>
                <span>Divisa</span>
                <span className="opt">Cobrado</span>
                <span className="opt">Comisiones</span>
                <span>Total</span>
              </THead>
              {shown.map((r) => {
                if (!r)
                  return (
                    <button key="gap" type="button" onClick={() => setAll(true)} className="w-full py-1.5 text-center text-[12px] text-mute transition-colors hover:bg-wash hover:text-ink">
                      ··· {data.rows.length - TOP - BOTTOM} posiciones más · ver todas
                    </button>
                  );
                const id = r.asset?.id;
                return (
                  <TRow key={id ?? "otros"} onClick={id ? () => onOpen(id) : undefined}>
                    <L className="truncate font-[550]">{r.asset?.name ?? "Efectivo y otros"}</L>
                    <Cell value={r.priceEur} />
                    <Cell value={r.fxEur} />
                    <span className="opt">
                      <Cell value={r.incomeEur} />
                    </span>
                    <span className="opt">
                      <Cell value={r.feesEur} />
                    </span>
                    <Cell value={r.totalEur} strong />
                  </TRow>
                );
              })}
              <TFoot>
                <L>Toda la cartera</L>
                <span className="priv">{eurSigned(data.priceEur)}</span>
                <span className="priv">{eurSigned(data.fxEur)}</span>
                <span className="priv opt">{eurSigned(data.incomeEur)}</span>
                <span className="priv opt">{eurSigned(data.feesEur)}</span>
                <span className="priv">{eurSigned(data.totalEur)}</span>
              </TFoot>
            </Table>
            {all && data.rows.length > TOP + BOTTOM + 2 && (
              <button type="button" onClick={() => setAll(false)} className="w-full py-1.5 text-center text-[12px] text-mute transition-colors hover:bg-wash hover:text-ink">
                Ver solo las {TOP} que más suman y las {BOTTOM} que más restan
              </button>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
