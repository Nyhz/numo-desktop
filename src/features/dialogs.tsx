import { PatternDialog } from "./PatternDialog.tsx";
import { Check, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { accountKey, isTxCsv, parseNumber, parseTxCsv, planImport, type ImportPlan, type ImportRow } from "../../shared/csv.ts";
import { todayIso } from "../../shared/dates.ts";
import { ACCOUNT_KINDS, ACCOUNT_KIND_LABEL, ASSET_KINDS, ASSET_KIND_LABEL, PRICE_SOURCES, PRICE_SOURCE_LABEL, PRICE_SOURCE_SHORT, SOURCE_BY_ISIN, SOURCE_CODE, type Account, type Asset, type PriceSource } from "../../shared/types.ts";
import { probeSource, searchMarket, type Probe, type ProbeInput, type SearchHit } from "../data/market.ts";
import { backend, getApp, importPlan, isExample, sync, syncSoon, removeAccount, removeAsset, saveAccount, saveAsset, setPrice, useApp, useDerived } from "../data/store.ts";
import { countryOfIsin } from "../../shared/engine/reports.ts";
import { ALL_COUNTRIES, countryName, dateBrief, dateShort, num, price } from "../lib/format.ts";
import { closeDialog, useDialog } from "../ui/dialogs.ts";
import { Btn, Dialog, ErrorLine, Field, flagField, toast } from "../ui/kit.tsx";
import { MortgageEventDialog, PropertyDialog, ValuationDialog } from "./property-dialogs.tsx";
import { HistoryDialog } from "./HistoryDialog.tsx";
import { RestoreDialog } from "./RestoreDialog.tsx";
import { TakeoverDialog } from "./TakeoverDialog.tsx";
import { TxDialog } from "./TxDialog.tsx";

/**
 * Países que se ofrecen para la entidad de una cuenta: España, los de la UE y los
 * habituales de brókers, bancos y exchanges. El nombre lo pone el navegador.
 */
// Todos los países: España delante y el resto por orden alfabético.
const COUNTRIES = ALL_COUNTRIES;
const COUNTRY_OPTIONS = ALL_COUNTRIES;

// ── Cuenta ─────────────────────────────────────────────────────────────────

function AccountDialog({ account }: { account?: Account }) {
  const d = useDerived();
  const [f, setF] = useState({
    name: account?.name ?? "",
    institution: account?.institution ?? "",
    kind: account?.kind ?? "broker",
    currency: account?.currency ?? "EUR",
    // Solo el fondo de emergencia lleva efectivo: el resto de cuentas siguen inversiones.
    trackCash: (account?.kind ?? "broker") === "emergency",
    country: account?.country ?? "ES",
    archived: account?.archived ?? false,
  });
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const txCount = account ? d.state.txs.filter((t) => t.accountId === account.id || t.toAccountId === account.id).length : 0;

  const save = async () => {
    const res = await saveAccount(f, account?.id);
    if (!res.ok) {
      flagField(res.field);
      return setError(res.error);
    }
    toast(account ? "Cuenta guardada" : "Cuenta creada");
    closeDialog();
  };
  const remove = async () => {
    if (!account) return;
    const res = await removeAccount(account.id);
    if (!res.ok) return setError(res.error);
    toast("Cuenta eliminada");
    closeDialog();
  };

  return (
    <Dialog
      open
      onClose={closeDialog}
      title={account ? "Editar cuenta" : "Nueva cuenta"}
      width={460}
      footer={
        confirming ? (
          <>
            <span className="mr-auto text-[13px] text-ink2">
              {txCount ? `Se borrarán también sus ${txCount} operaciones. No se puede deshacer.` : "La cuenta se borrará."}
            </span>
            <Btn onClick={() => setConfirming(false)}>Conservar</Btn>
            <Btn variant="danger" onClick={remove}>
              Eliminar cuenta
            </Btn>
          </>
        ) : (
          <>
            {account && (
              <Btn variant="danger" className="mr-auto" onClick={() => setConfirming(true)}>
                Eliminar
              </Btn>
            )}
            <Btn onClick={closeDialog}>Cancelar</Btn>
            <Btn variant="cta" onClick={save}>
              {account ? "Guardar" : "Crear cuenta"}
            </Btn>
          </>
        )
      }
    >
      <form
        className="grid gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="Nombre">
          <input className="field" data-field="name" autoFocus placeholder="p. ej. Bróker principal" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="Entidad" hint="opcional">
          <input className="field" data-field="institution" value={f.institution} onChange={(e) => setF({ ...f, institution: e.target.value })} />
        </Field>
        <div className="grid grid-cols-[1fr_96px] gap-3">
          <Field label="Tipo">
            <select className="field" value={f.kind} onChange={(e) => {
                const kind = e.target.value as Account["kind"];
                // «Sin entidad» solo existe para un monedero de criptomonedas.
                setF({ ...f, kind, trackCash: kind === "emergency", country: kind !== "crypto" && !f.country ? "ES" : f.country });
              }}>
              {ACCOUNT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {ACCOUNT_KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Divisa">
            <input className="field uppercase" data-field="currency" maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} />
          </Field>
        </div>
        <Field label="País de la entidad" hint="para los modelos 720 y 721">
          <select className="field" value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })}>
            {COUNTRY_OPTIONS.map((c) => (
              <option key={c} value={c}>
                {countryName(c)}
              </option>
            ))}
            {f.kind === "crypto" && <option value="">Ninguna: un monedero propio</option>}
            {/* Una cuenta con un país que no está en la lista lo conserva. */}
            {f.country && !COUNTRIES.includes(f.country) && <option value={f.country}>{countryName(f.country)}</option>}
          </select>
        </Field>
        {f.country !== "ES" && (
          <p className="-mt-1 text-[12px] text-pretty text-mute">
            {f.country
              ? "Lo que tengas en esta cuenta entra en la declaración de bienes en el extranjero: el modelo 720 (cuentas, valores y fondos) o el 721 (criptomonedas). Lo verás en Informes."
              : "Las criptomonedas de un monedero propio no las custodia ninguna entidad: no van al modelo 721."}
          </p>
        )}
        {f.kind === "emergency" && (
          // Un fondo de emergencia es solo su saldo: no hay nada que elegir sobre el efectivo.
          <p className="-mt-1 text-[12px] text-pretty text-mute">
            Cuenta para tu patrimonio, pero queda fuera de la cartera y de su rentabilidad: es dinero que no se invierte. Su saldo solo se mueve con lo que registres en ella: ingresos, retiradas y los
            intereses que te pague. Las compras de tus otras cuentas no lo tocan, y aquí no se pueden registrar compras.
          </p>
        )}
        {account && (
          <label className="flex items-center gap-2.5">
            <input type="checkbox" className="accent-[var(--acc)]" checked={f.archived} onChange={(e) => setF({ ...f, archived: e.target.checked })} />
            Archivada: se conserva su historia pero no aparece al registrar operaciones
          </label>
        )}
        <ErrorLine text={error} />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

// ── Activo ─────────────────────────────────────────────────────────────────

const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
type AssetForm = { name: string; kind: Asset["kind"]; symbol: string; isin: string; currency: string; priceSource: Asset["priceSource"]; taxCountry: string };
const sourceKey = (f: Pick<AssetForm, "priceSource" | "symbol" | "isin" | "currency">) =>
  `${f.priceSource}|${f.priceSource === "manual" ? "" : SOURCE_BY_ISIN[f.priceSource] ? f.isin.trim() : f.symbol.trim()}|${f.currency}`;
/** Qué le falta al formulario para poder preguntar a la fuente elegida. */
const missing = (f: Pick<AssetForm, "priceSource" | "symbol" | "isin">): string | null => {
  const src = f.priceSource;
  if (src === "manual" || src === "indexa") return null;
  if (SOURCE_BY_ISIN[src]) return f.isin.trim() ? null : `Para usar ${PRICE_SOURCE_SHORT[src]} hace falta el ISIN`;
  return f.symbol.trim() ? null : `Para usar ${PRICE_SOURCE_SHORT[src]} hace falta ${src === "binance" ? "el par, por ejemplo ETHEUR" : src === "nasdaq" ? "el ticker" : "el símbolo"}`;
};
/** A qué bolsa corresponde un resultado de la búsqueda, para preferirla a Yahoo. */
const exchangeFor = (symbol: string, hasIsin: boolean): PriceSource | null =>
  /\.(DE|F)$/i.test(symbol) ? (hasIsin ? "xetra" : null) : /\.MC$/i.test(symbol) ? (hasIsin ? "bme" : null) : /^[A-Z][A-Z.-]{0,5}$/.test(symbol) && !symbol.includes(".") ? "nasdaq" : null;

/**
 * Alta y edición de un activo. Se puede buscar en el mercado para rellenarlo y,
 * antes de guardar, se pregunta a la fuente para no dejar un activo sin precio.
 */
function AssetDialog({ asset, stay }: { asset?: Asset; stay?: boolean }) {
  const example = useApp((s) => isExample(s));
  const assets = useApp((s) => (s.demo ?? s.loaded).state.assets);
  const meta = useApp((s) => (s.demo ?? s.loaded).meta);
  const [f, setF] = useState<AssetForm>({
    name: asset?.name ?? "",
    kind: asset?.kind ?? "stock",
    symbol: asset?.symbol ?? "",
    isin: asset?.isin ?? "",
    currency: asset?.currency ?? "EUR",
    priceSource: asset?.priceSource ?? "yahoo",
    taxCountry: asset?.taxCountry ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Última comprobación correcta y a qué datos corresponde. */
  const [check, setCheck] = useState<{ key: string; probe: Probe } | null>(null);
  /** Clave de la fuente que falló: permite guardar igualmente sin volver a preguntar. */
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  const key = sourceKey(f);
  const verified = check?.key === key ? check.probe : null;
  const code = SOURCE_CODE[f.priceSource];
  const needsKey = !example && f.priceSource === "indexa" && !meta["connected:indexa"];
  const term = q.trim();
  const termIsin = ISIN.test(term.toUpperCase()) ? term.toUpperCase() : null;

  useEffect(() => {
    setHits([]);
    if (example || term.length < 2) return;
    let alive = true;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const found = await searchMarket(backend.httpGet, term);
        if (alive) setHits(found.filter((h) => !assets.some((a) => a.id !== asset?.id && a.symbol === h.symbol)).slice(0, 6));
      } catch {
        // Sin conexión o con el límite de peticiones se puede seguir rellenando a mano.
      } finally {
        if (alive) setSearching(false);
      }
    }, 320);
    return () => {
      alive = false;
      clearTimeout(timer);
      setSearching(false);
    };
  }, [term, example, assets, asset?.id]);

  /** Rellena el formulario con lo que dice la fuente y lo deja comprobado. */
  const adopt = async (next: AssetForm, takeName: boolean, fallback?: PriceSource) => {
    setBusy(true);
    setError(null);
    try {
      const ask = (f: AssetForm) => probeSource(backend.httpGet, { priceSource: f.priceSource as ProbeInput["priceSource"], symbol: f.symbol || null, isin: f.isin || null, currency: f.currency });
      let probe: Probe;
      try {
        probe = await ask(next);
      } catch (e) {
        // La bolsa no lo reconoce: se queda con la fuente de respaldo si la hay. Un fallo
        // de conexión o del servidor no: sería cambiar de fuente para siempre por un mal rato.
        if (!fallback || /Sin conexión|HTTP 5\d\d|HTTP 429/.test(e instanceof Error ? e.message : String(e))) throw e;
        next = { ...next, priceSource: fallback };
        probe = await ask(next);
      }
      const filled = { ...next, symbol: probe.code ?? next.symbol, currency: probe.currency, kind: probe.kind ?? next.kind, name: takeName && probe.name ? probe.name : next.name };
      setF(filled);
      setCheck({ key: sourceKey(filled), probe });
      setFailedKey(null);
      setQ("");
    } catch (e) {
      setError(`No se pudo consultar ${next.priceSource === "ft" ? next.isin : next.symbol}: ${e instanceof Error ? e.message : e}`);
    } finally {
      setBusy(false);
    }
  };
  const pickHit = (h: SearchHit) => {
    // El ISIN solo se sabe si se buscó por ISIN: el de una elección anterior sería de otro instrumento.
    const isin = termIsin ?? (asset && h.symbol === asset.symbol ? f.isin : "");
    // Si se sabe en qué bolsa cotiza, el precio se pide a la bolsa y Yahoo queda de respaldo.
    const exchange = h.kind === "crypto" || h.kind === "fund" ? null : exchangeFor(h.symbol, !!isin);
    return adopt({ ...f, name: asset ? f.name : h.name, kind: h.kind, symbol: h.symbol, priceSource: exchange ?? "yahoo", isin }, false, exchange ? "yahoo" : undefined);
  };
  const pickFund = () => adopt({ ...f, kind: "fund", symbol: "", isin: termIsin!, priceSource: "fundinfo" }, !asset || !f.name.trim(), "ft");

  const save = async () => {
    setError(null);
    let data = { ...f, symbol: f.symbol.trim(), isin: f.isin.trim().toUpperCase() };
    const lacks = missing(data);
    if (lacks) return setError(lacks);
    const changed = !asset || sourceKey({ priceSource: asset.priceSource, symbol: asset.symbol ?? "", isin: asset.isin ?? "", currency: asset.currency }) !== key;
    let probe = verified;
    // Antes de guardar una fuente nueva se comprueba que da precio.
    if (data.priceSource !== "manual" && changed && !probe && failedKey !== key && !example) {
      setBusy(true);
      try {
        probe = await probeSource(backend.httpGet, { priceSource: data.priceSource, symbol: data.symbol || null, isin: data.isin || null, currency: data.currency });
        data = { ...data, symbol: probe.code ?? data.symbol, currency: probe.currency, name: data.name.trim() || probe.name || "" };
      } catch (e) {
        setFailedKey(key);
        return setError(
          `${PRICE_SOURCE_SHORT[data.priceSource]} no da precio${SOURCE_BY_ISIN[data.priceSource] ? ` para ${data.isin}` : data.symbol ? ` para ${data.symbol}` : ""}: ${e instanceof Error ? e.message : e}. Corrige el dato, o guárdalo igualmente y quedará con aviso en Activos.`,
        );
      } finally {
        setBusy(false);
      }
    }
    const res = await saveAsset({ ...data, symbol: data.symbol || null, isin: data.isin || null, taxCountry: data.taxCountry || null }, asset?.id);
    if (!res.ok) {
      flagField(res.field);
      return setError(res.error);
    }
    // Uno recién dado de alta no se tiene todavía: queda archivado hasta su primera compra.
    const done = asset ? "Activo guardado" : "Activo añadido: aparecerá en la lista al registrar su primera compra";
    toast(probe ? `${done} · ${price(probe.price, probe.currency)} a ${dateBrief(probe.date, todayIso())}` : done);
    closeDialog();
    if (changed) syncSoon();
  };
  const [confirming, setConfirming] = useState(false);
  const remove = async () => {
    if (!asset) return;
    setConfirming(false);
    const res = await removeAsset(asset.id);
    if (!res.ok) return setError(res.error);
    toast("Activo eliminado");
    closeDialog();
    if (!stay) history.back();
  };

  return (
    <Dialog
      open
      onClose={closeDialog}
      title={asset ? "Editar activo" : "Añadir activo"}
      width={500}
      footer={
        confirming ? (
          <>
            <span className="mr-auto text-[13px] text-ink2">Se borrará con su histórico de precios. No se puede deshacer.</span>
            <Btn onClick={() => setConfirming(false)}>Conservar</Btn>
            <Btn variant="danger" onClick={remove}>
              Eliminar activo
            </Btn>
          </>
        ) : (
          <>
            {asset && (
              <Btn variant="danger" className="mr-auto" onClick={() => setConfirming(true)}>
                Eliminar
              </Btn>
            )}
            <Btn onClick={closeDialog}>Cancelar</Btn>
            <Btn variant="cta" onClick={save} disabled={busy}>
              {busy ? "Comprobando…" : failedKey === key ? "Guardar igualmente" : asset ? "Guardar" : "Añadir activo"}
            </Btn>
          </>
        )
      }
    >
      <form
        className="grid gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {!example && (
          <div className="pt-0.5">
            <div className="relative">
              <Search size={14} className="pointer-events-none absolute top-2.5 left-3 text-mute" />
              <input
                className="field pl-9"
                data-autofocus={asset ? undefined : ""}
                placeholder={asset ? "Buscar otra cotización: nombre, símbolo o ISIN" : "Buscar en el mercado: nombre, símbolo o ISIN"}
                value={q}
                disabled={busy}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && term) {
                    e.preventDefault();
                    if (hits[0]) void pickHit(hits[0]);
                    else if (termIsin) void pickFund();
                  }
                }}
              />
            </div>
            {term.length >= 2 && (
              <ul className="mt-1.5 rounded-xl border border-line2 bg-raised p-1">
                {hits.map((h) => (
                  <li key={h.symbol}>
                    <button type="button" className="flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-wash" onClick={() => void pickHit(h)}>
                      <span className="truncate">{h.name}</span>
                      <span className="ml-auto shrink-0 text-[12px] text-mute">{[h.symbol, h.exchange, ASSET_KIND_LABEL[h.kind]].filter(Boolean).join("  ")}</span>
                    </button>
                  </li>
                ))}
                {termIsin && (
                  <li>
                    <button type="button" className="flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-wash" onClick={() => void pickFund()}>
                      <span className="text-ink2">Buscar {termIsin} como fondo de inversión</span>
                      <span className="ml-auto shrink-0 text-[12px] text-mute">en {f.currency}</span>
                    </button>
                  </li>
                )}
                {searching && <li className="px-2.5 py-1.5 text-[12px] text-mute">Buscando…</li>}
                {!searching && hits.length === 0 && !termIsin && <li className="px-2.5 py-1.5 text-[12px] text-mute">Sin resultados. Puedes rellenar los datos a mano.</li>}
              </ul>
            )}
          </div>
        )}
        <Field label="Nombre">
          <input className="field" data-field="name" data-autofocus={asset ? "" : undefined} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <div className="grid grid-cols-[1fr_96px] gap-3">
          <Field label="Tipo">
            <select className="field" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as Asset["kind"] })}>
              {ASSET_KINDS.map((k) => (
                <option key={k} value={k}>
                  {ASSET_KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Divisa">
            <input className="field uppercase" data-field="currency" maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} />
          </Field>
        </div>
        <Field label="De dónde sale el precio">
          <select className="field" value={f.priceSource} onChange={(e) => setF({ ...f, priceSource: e.target.value as Asset["priceSource"] })}>
            {PRICE_SOURCES.map((k) => (
              <option key={k} value={k}>
                {PRICE_SOURCE_LABEL[k]}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="ISIN" hint={SOURCE_BY_ISIN[f.priceSource] ? "necesario" : "opcional"}>
            <input className="field uppercase" data-field="isin" maxLength={12} value={f.isin} onChange={(e) => setF({ ...f, isin: e.target.value.toUpperCase() })} />
          </Field>
          <Field label={code?.label ?? "Código en la fuente"} hint={!code ? "no se usa" : code.required ? "necesario" : (code.hint ?? "opcional")}>
            <input className="field" data-field="symbol" placeholder={code ? `p. ej. ${code.example}` : ""} disabled={!code} value={f.symbol} onChange={(e) => setF({ ...f, symbol: e.target.value })} />
          </Field>
        </div>
        {f.kind !== "crypto" && (
          <Field label="País de retención de los dividendos" hint="para la doble imposición">
            <select className="field" value={f.taxCountry} onChange={(e) => setF({ ...f, taxCountry: e.target.value })}>
              <option value="">{countryOfIsin(f.isin) ? `El del ISIN: ${countryName(countryOfIsin(f.isin))}` : "El del ISIN"}</option>
              {ALL_COUNTRIES.map((c) => (
                <option key={c} value={c}>
                  {countryName(c)}
                </option>
              ))}
            </select>
          </Field>
        )}
        {verified ? (
          <p className="flex items-center gap-2 text-[12.5px] text-ink2">
            <Check size={14} strokeWidth={2.4} className="shrink-0 text-up" />
            <span>
              {PRICE_SOURCE_SHORT[f.priceSource]} lo cotiza a <span className="font-medium text-ink">{price(verified.price, verified.currency)}</span>, precio del{" "}
              {dateBrief(verified.date, todayIso())}.
            </span>
          </p>
        ) : (
          <p className="text-[12px] text-pretty text-mute">
            {f.priceSource === "manual"
              ? "Con precio manual el activo no se actualiza solo: tendrás que poner tú cada precio y aparecerá con aviso en Activos."
              : needsKey
                ? "Indexa necesita tu token: ponlo antes en Ajustes → Conexiones."
                : "Al guardar se comprueba que la fuente da precio. Después se actualiza solo, lo tengas o no en cartera."}
          </p>
        )}
        <ErrorLine text={error} />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

// ── Precio manual ──────────────────────────────────────────────────────────

function PriceDialog({ asset }: { asset: Asset }) {
  const d = useDerived();
  const [date, setDate] = useState(todayIso());
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const recent = [...(d.state.prices[asset.id] ?? [])].slice(-6).reverse();

  const save = async () => {
    const close = parseNumber(value);
    if (close == null || !(close > 0)) return setError("Escribe un precio mayor que cero");
    const res = await setPrice(asset.id, date, close);
    if (!res.ok) return setError(res.error);
    toast("Precio guardado");
    closeDialog();
  };

  return (
    <Dialog
      open
      onClose={closeDialog}
      title={`Precio de ${asset.name}`}
      width={420}
      footer={
        <>
          <Btn onClick={closeDialog}>Cancelar</Btn>
          <Btn variant="cta" onClick={save}>
            Guardar precio
          </Btn>
        </>
      }
    >
      <form
        className="grid gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="Fecha">
            <input type="date" className="field" max={todayIso()} value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label={`Precio (${asset.currency})`}>
            <input className="field" inputMode="decimal" autoFocus value={value} onChange={(e) => setValue(e.target.value)} />
          </Field>
        </div>
        {recent.length > 0 && (
          <div>
            <div className="mb-1 text-[12px] text-ink2">Últimos precios guardados</div>
            <table className="tbl">
              <tbody>
                {recent.map(([dt, v]) => (
                  <tr key={dt}>
                    <td>{dateShort(dt)}</td>
                    <td className="r">{price(v, asset.currency)}</td>
                    <td className="r w-0">
                      <Btn size="sm" variant="ghost" onClick={() => void setPrice(asset.id, dt, null)}>
                        Quitar
                      </Btn>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ErrorLine text={error} />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

// ── Importar CSV ───────────────────────────────────────────────────────────

type Issue = { line: number; message: string };
/** Un archivo elegido: sus filas, o nulo si no es un CSV de operaciones. */
type Loaded = { file: string; rows: ImportRow[] | null; errors: Issue[] };
/** Lo que el usuario dice de cada cuenta y activo nuevos antes de importar. */
type AccountChoice = { kind: Account["kind"]; country: string };

/**
 * Carga inicial de operaciones desde un CSV con el formato que la propia app
 * exporta: para quien llega con su historia en una hoja de cálculo. Las cuentas y
 * los activos nuevos se enseñan antes, para elegir su tipo y país; cada archivo
 * se importa sobre lo que dejaron los anteriores; y lo que ya estaba se salta.
 */
function ImportDialog() {
  const d = useDerived();
  const [files, setFiles] = useState<Loaded[]>([]);
  const [accounts, setAccounts] = useState<Record<string, AccountChoice>>({});
  const [kinds, setKinds] = useState<Record<string, Asset["kind"]>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const read = async (list: FileList | null) => {
    setError(null);
    const out: Loaded[] = [];
    for (const file of Array.from(list ?? [])) {
      const text = await file.text();
      if (!isTxCsv(text)) {
        out.push({ file: file.name, rows: null, errors: [] });
        continue;
      }
      const parsed = parseTxCsv(text);
      out.push({ file: file.name, rows: parsed.rows, errors: parsed.errors });
    }
    setFiles(out);
  };

  // Lo nuevo de todos los archivos juntos, una sola vez cada cosa.
  const preview = planImport(files.flatMap((f) => f.rows ?? []), d.state);
  const accountOf = (a: ImportPlan["newAccounts"][number]): AccountChoice => accounts[accountKey(a.name)] ?? { kind: a.kind, country: a.country };
  const kindOf = (a: ImportPlan["newAssets"][number]) => kinds[a.key] ?? a.kind;

  const run = async () => {
    setBusy(true);
    setError(null);
    let imported = 0;
    let skipped = 0;
    try {
      for (const f of files) {
        if (!f.rows?.length) continue;
        // El plan de cada archivo, con lo que ya han dejado los anteriores.
        const now = getApp();
        const plan = planImport(f.rows, (now.demo ?? now.loaded).state);
        for (const a of plan.newAccounts) Object.assign(a, accountOf(a));
        for (const a of plan.newAssets) a.kind = kindOf(a);
        const res = await importPlan(plan);
        if (!res.ok) return setError(`${f.file}: ${res.error}`);
        imported += res.value.imported;
        skipped += res.value.skipped;
      }
      toast(`Importadas ${imported} operaciones${skipped ? ` · ${skipped} ya estaban y se han saltado` : ""}`);
      void sync(false);
      closeDialog();
    } finally {
      setBusy(false);
    }
  };

  const blocking = files.some((f) => f.errors.length > 0);
  const anything = files.some((f) => f.rows?.length);

  return (
    <Dialog
      open
      onClose={closeDialog}
      title="Importar operaciones"
      width={640}
      footer={
        <>
          <Btn onClick={closeDialog}>Cancelar</Btn>
          <Btn variant="cta" disabled={!anything || blocking || busy} onClick={run}>
            {busy ? "Importando…" : "Importar"}
          </Btn>
        </>
      }
    >
      <div className="grid gap-4">
        <p className="text-ink2">
          Elige uno o varios CSV de operaciones con el formato que exporta Numo (Operaciones → CSV sirve de plantilla). Se crean las cuentas y los activos que falten; las operaciones que ya están
          se saltan. Cada archivo se importa entero o nada: si una línea falla, no se guarda ese archivo.
        </p>
        <input type="file" accept=".csv,text/csv,text/plain" multiple className="field h-auto py-2" onChange={(e) => void read(e.target.files)} />

        {files.map((f) => (
          <div key={f.file} className="border-t border-line pt-3">
            <div className="mb-1 font-semibold">{f.file}</div>
            {!f.rows ? (
              <div className="text-down">No se reconoce la cabecera: tiene que llevar al menos las columnas fecha, tipo y cuenta.</div>
            ) : (
              <>
                <div className="text-ink2">{f.rows.length === 1 ? "1 operación" : `${f.rows.length} operaciones`}</div>
                {f.errors.length > 0 && (
                  <ul className="mt-2 max-h-36 overflow-y-auto text-[12.5px] text-down">
                    {f.errors.slice(0, 50).map((e, i) => (
                      <li key={i}>
                        Línea {e.line}: {e.message}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        ))}

        {preview.newAccounts.length > 0 && (
          <div className="grid gap-2 border-t border-line pt-3">
            <div className="font-semibold">Cuentas nuevas</div>
            <p className="-mt-1 text-[12.5px] text-mute">El tipo decide qué operaciones admite; el país, si cuenta para los modelos 720 y 721.</p>
            {preview.newAccounts.map((a) => {
              const c = accountOf(a);
              const set = (patch: Partial<AccountChoice>) => setAccounts((x) => ({ ...x, [accountKey(a.name)]: { ...c, ...patch } }));
              return (
                <div key={a.name} className="grid items-center gap-2" style={{ gridTemplateColumns: "minmax(0,1fr) 170px 170px" }}>
                  <span className="truncate">{a.name}</span>
                  <select className="field h-8" aria-label={`Tipo de ${a.name}`} value={c.kind} onChange={(e) => set({ kind: e.target.value as Account["kind"] })}>
                    {ACCOUNT_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {ACCOUNT_KIND_LABEL[k]}
                      </option>
                    ))}
                  </select>
                  <select className="field h-8" aria-label={`País de ${a.name}`} value={c.country} onChange={(e) => set({ country: e.target.value })}>
                    {COUNTRY_OPTIONS.map((code) => (
                      <option key={code} value={code}>
                        {countryName(code)}
                      </option>
                    ))}
                    {c.kind === "crypto" && <option value="">Ninguna: un monedero propio</option>}
                  </select>
                </div>
              );
            })}
          </div>
        )}

        {preview.newAssets.length > 0 && (
          <div className="grid gap-2 border-t border-line pt-3">
            <div className="font-semibold">Activos nuevos</div>
            <p className="-mt-1 text-[12.5px] text-mute">El tipo cuenta para los informes (el aviso de recompra, el modelo 721 de las criptomonedas) y para los traspasos, que solo se permiten entre fondos.</p>
            {preview.newAssets.map((a) => (
              <div key={a.key} className="grid items-center gap-2" style={{ gridTemplateColumns: "minmax(0,1fr) 170px" }}>
                <span className="truncate">
                  {a.name} {a.isin && <span className="text-[12px] text-mute">· {a.isin}</span>}
                </span>
                <select className="field h-8" aria-label={`Tipo de ${a.name}`} value={kindOf(a)} onChange={(e) => setKinds((x) => ({ ...x, [a.key]: e.target.value as Asset["kind"] }))}>
                  {ASSET_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {ASSET_KIND_LABEL[k]}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        )}
        <ErrorLine text={error} />
      </div>
    </Dialog>
  );
}

/** Monta el diálogo abierto, si hay alguno. */
export function Dialogs() {
  const dlg = useDialog();
  if (!dlg) return null;
  switch (dlg.kind) {
    case "tx":
      return <TxDialog key={dlg.tx?.id ?? "new"} tx={dlg.tx} preset={dlg.preset} />;
    case "account":
      return <AccountDialog account={dlg.account} />;
    case "asset":
      return <AssetDialog key={dlg.asset?.id ?? "new"} asset={dlg.asset} stay={dlg.stay} />;
    case "price":
      return <PriceDialog asset={dlg.asset} />;
    case "import":
      return <ImportDialog />;
    case "pattern":
      return <PatternDialog key={dlg.mode} mode={dlg.mode} thenHide={dlg.thenHide} />;
    case "restore":
      return <RestoreDialog />;
    case "takeover":
      return <TakeoverDialog />;
    case "history":
      return <HistoryDialog table={dlg.table} id={dlg.id} title={dlg.title} />;
    case "property":
      return <PropertyDialog property={dlg.property} />;
    case "mortgageEvent":
      return <MortgageEventDialog mortgage={dlg.mortgage} type={dlg.type} amount={dlg.amount} mode={dlg.mode} />;
    case "valuation":
      return <ValuationDialog property={dlg.property} />;
  }
}
