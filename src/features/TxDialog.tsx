import { useEffect, useMemo, useRef, useState } from "react";
import { parseNumber } from "../../shared/csv.ts";
import { dayNum, isIsoDate, todayIso } from "../../shared/dates.ts";
import { holdingsAt, r2 } from "../../shared/engine/ledger.ts";
import { grossFromNet } from "../../shared/engine/reports.ts";
import { ACCOUNT_TX_TYPES, TX_LABEL, TX_TYPES, allowsTx, cashOnly, needsAsset, type Tx, type TxType } from "../../shared/types.ts";
import { ecbRate, removeTx, restoreTx, saveTx, useDerived } from "../data/store.ts";
import { dateShort, eur, fxRate, money, num, units } from "../lib/format.ts";
import { closeDialog } from "../ui/dialogs.ts";
import { Btn, Dialog, Field, Pills, toast } from "../ui/kit.tsx";
import { markFresh } from "../ui/motion.ts";
import { AssetPicker } from "./AssetPicker.tsx";

type Form = {
  type: TxType;
  date: string;
  accountId: string;
  assetId: string;
  quantity: string;
  price: string;
  amount: string;
  currency: string;
  fxRate: string;
  fee: string;
  feeCurrency: string;
  taxSource: string;
  taxHome: string;
  toAccountId: string;
  toAssetId: string;
  toQuantity: string;
  note: string;
};

const str = (n: number | null | undefined) => (n == null || n === 0 ? "" : String(n).replace(".", ","));
const LAST_ACCOUNT = "numo.lastAccount";
// Si la cuenta retiene el 19 % de los intereses (las de IBAN español lo hacen). Se recuerda por cuenta.
const WITHHOLDS = (accountId: string) => `numo.retiene.${accountId}`;
const withholds = (accountId: string) => localStorage.getItem(WITHHOLDS(accountId)) !== "0";
const SAVED: Record<TxType, string> = {
  buy: "Compra guardada",
  sell: "Venta guardada",
  dividend: "Dividendo guardado",
  interest: "Interés guardado",
  deposit: "Ingreso guardado",
  withdrawal: "Retirada guardada",
  fee: "Comisión guardada",
  transfer: "Traspaso guardado",
};

export function TxDialog({ tx, preset }: { tx?: Tx; preset?: { type?: TxType; assetId?: string; accountId?: string } }) {
  const d = useDerived();
  const accounts = d.state.accounts.filter((a) => !a.archived || a.id === tx?.accountId);

  const initial = (): Form => {
    if (tx) {
      return {
        type: tx.type,
        date: tx.date,
        accountId: tx.accountId,
        assetId: tx.assetId ?? "",
        quantity: str(tx.quantity),
        price: str(tx.price),
        // Del interés se escribe lo que llega a la cuenta; el bruto se deduce.
        amount: str(tx.type === "interest" ? r2((tx.amount ?? 0) - tx.taxSource - tx.taxHome) : tx.amount),
        currency: tx.currency,
        fxRate: tx.currency === "EUR" ? "" : str(tx.fxRate),
        fee: str(tx.fee),
        feeCurrency: tx.feeCurrency,
        taxSource: str(tx.taxSource),
        taxHome: str(tx.taxHome),
        toAccountId: tx.toAccountId ?? "",
        toAssetId: tx.toAssetId ?? "",
        toQuantity: str(tx.toQuantity),
        note: tx.note,
      };
    }
    // Se abre en una cuenta donde quepa la operación pedida (desde un activo, una compra).
    const wanted = preset?.type ?? (preset?.assetId ? "buy" : undefined);
    const fits = accounts.filter((a) => !wanted || allowsTx(a.kind, wanted));
    const remembered = localStorage.getItem(LAST_ACCOUNT);
    const account =
      accounts.find((a) => a.id === preset?.accountId) ?? fits.find((a) => a.id === remembered) ?? fits[0] ?? accounts[0];
    const allowed = account ? ACCOUNT_TX_TYPES[account.kind] : TX_TYPES;
    return {
      type: wanted && allowed.includes(wanted) ? wanted : allowed[0]!,
      date: todayIso(),
      accountId: account?.id ?? "",
      assetId: preset?.assetId ?? "",
      quantity: "",
      price: "",
      amount: "",
      currency: "EUR",
      fxRate: "",
      fee: "",
      feeCurrency: "EUR",
      taxSource: "",
      taxHome: "",
      toAccountId: "",
      toAssetId: "",
      toQuantity: "",
      note: "",
    };
  };

  const [f, setF] = useState<Form>(initial);
  const [withheld, setWithheld] = useState(() => (tx?.type === "interest" && tx.taxHome > 0) || withholds(tx?.accountId ?? initial().accountId));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // El cambio de la operación es, por este orden: el que sale del importe en EUR que
  // cargó el bróker, el que se escriba, o el de referencia del BCE (que se enseña como
  // sugerencia: no hay que borrarlo para poner otro). null = aún se está pidiendo.
  const [ecb, setEcb] = useState<{ rate: number; date: string } | "none" | null>(null);
  const [eurText, setEurText] = useState("");
  const firstField = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<Form>) => setF((cur) => ({ ...cur, ...patch }));

  const account = d.accounts.get(f.accountId);
  const asset = d.assets.get(f.assetId);
  const isTrade = f.type === "buy" || f.type === "sell";
  const isIncome = f.type === "dividend" || f.type === "interest";
  const isInterest = f.type === "interest";
  const isTransfer = f.type === "transfer";
  const fromFund = asset?.kind === "fund";

  // Cada cuenta recuerda si retiene los intereses.
  useEffect(() => {
    if (!tx) setWithheld(withholds(f.accountId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.accountId]);

  // La divisa la marca el activo en compraventas; en el resto se propone y se puede cambiar.
  useEffect(() => {
    if (tx) return;
    if (isTrade || isTransfer) {
      if (asset && asset.currency !== f.currency) set({ currency: asset.currency, feeCurrency: f.feeCurrency === "EUR" ? "EUR" : asset.currency });
    } else if (f.type === "dividend") {
      if (asset) set({ currency: asset.currency });
    } else if (account) set({ currency: account.currency });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.type, f.assetId, f.accountId]);

  const currency = f.currency.toUpperCase();
  const foreign = currency !== "EUR" && /^[A-Z]{3}$/.test(currency);

  // Tipo de referencia del BCE para la fecha.
  useEffect(() => {
    setEcb(null);
    if (!foreign || !isIsoDate(f.date)) return;
    let alive = true;
    void ecbRate(currency, f.date).then((hit) => {
      if (alive) setEcb(hit ? { rate: hit.rate, date: hit.date } : "none");
    });
    return () => {
      alive = false;
    };
  }, [currency, f.date, foreign]);

  // En el formulario manda la convención española: «1.500» es mil quinientos.
  const n = (s: string) => parseNumber(s, true);
  // Interés: se escribe el neto recibido; la retención, si no se escribe, es el 19 % del bruto.
  const interest = useMemo(() => {
    if (!isInterest) return null;
    const net = n(f.amount);
    if (net == null || Number.isNaN(net)) return null;
    const typed = f.taxHome.trim() ? n(f.taxHome) : null;
    if (typed != null) return { net, tax: typed, gross: r2(net + typed) };
    return withheld ? { net, ...grossFromNet(net) } : { net, tax: 0, gross: net };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isInterest, f.amount, f.taxHome, withheld]);
  const qty = n(f.quantity) ?? 0;
  const price = n(f.price) ?? 0;
  const fee = n(f.fee) ?? 0;
  // Importe de la operación en su divisa, sin comisiones: lo que el bróker convierte a EUR.
  const gross = isTrade ? qty * price : (n(f.amount) ?? 0);
  // «4.600» aquí son cuatro mil seiscientos: un importe en euros se escribe con punto de millar.
  const eurTotal = n(/^\d{1,3}(\.\d{3})+$/.test(eurText.trim()) ? eurText.replace(/\./g, "") : eurText);
  const fromEur = foreign && eurTotal != null && eurTotal > 0 && gross > 0;
  const ecbRateNow = ecb && ecb !== "none" ? ecb.rate : null;
  const fx = !foreign ? 1 : fromEur ? gross / eurTotal : (n(f.fxRate) ?? ecbRateNow ?? 0);
  // El cambio se guarda y se enseña con 8 decimales (FX_DIGITS), lo escriba uno o salga del importe en EUR.
  const rateText = fxRate;

  // Cierre del día como ayuda para el precio (en las unidades de la fecha de la operación).
  const closeHint = useMemo(() => {
    if (!isTrade || !asset || !isIsoDate(f.date)) return null;
    const day = dayNum(f.date);
    const p = d.ledger.market.price(asset.id, day);
    return p == null ? null : p * d.ledger.market.splitFactor(asset.id, day);
  }, [isTrade, asset, f.date, d.ledger]);

  const held = useMemo(() => {
    if (!asset || (f.type !== "sell" && !isTransfer)) return null;
    return holdingsAt(d.ledger, dayNum(d.today)).get(`${f.accountId}|${asset.id}`) ?? 0;
  }, [asset, f.type, f.accountId, isTransfer, d.ledger, d.today]);

  // Lo que hay hoy en la cuenta elegida: es lo que se ofrece con el campo de activo vacío.
  const inAccount = useMemo(() => {
    const ids = new Set<string>();
    const prefix = `${f.accountId}|`;
    for (const [k, q] of holdingsAt(d.ledger, dayNum(d.today))) if (q > 0 && k.startsWith(prefix)) ids.add(k.slice(prefix.length));
    return ids;
  }, [f.accountId, d.ledger, d.today]);

  const total = useMemo(() => {
    if (isTransfer) return null;
    let native: number;
    if (isTrade) {
      const feeNative = f.feeCurrency === "EUR" ? fee * fx : fee;
      native = f.type === "buy" ? qty * price + feeNative : qty * price - feeNative;
    } else {
      native = isInterest ? (interest?.net ?? 0) : (n(f.amount) ?? 0) - (isIncome ? (n(f.taxSource) ?? 0) + (n(f.taxHome) ?? 0) : 0);
    }
    if (!(native > 0) || !(fx > 0)) return null;
    return { native, eur: native / fx };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f, qty, price, fee, fx, interest]);

  const submit = async (again: boolean) => {
    if (saving) return;
    setError(null);
    const numbers = {
      quantity: n(f.quantity),
      price: n(f.price),
      amount: isInterest ? (interest?.gross ?? n(f.amount)) : n(f.amount),
      fxRate: !foreign ? 1 : Number.isNaN(fx) ? Number.NaN : fx > 0 ? fx : null,
      fee: n(f.fee) ?? 0,
      taxSource: isInterest ? 0 : (n(f.taxSource) ?? 0),
      taxHome: isInterest ? (interest?.tax ?? 0) : (n(f.taxHome) ?? 0),
      toQuantity: n(f.toQuantity),
    };
    if (Object.values(numbers).some((v) => v != null && Number.isNaN(v))) return setError("Hay un número que no se entiende. Usa coma o punto para los decimales.");
    if (foreign && eurText.trim() && !fromEur) return setError("El importe en EUR no se entiende, o falta el importe de la operación");
    if (foreign && !(numbers.fxRate! > 0)) return setError(`Indica el cambio de ${currency}`);
    setSaving(true);
    const res = await saveTx(
      {
        date: f.date,
        type: f.type,
        accountId: f.accountId,
        assetId: f.assetId || null,
        ...numbers,
        currency,
        feeCurrency: foreign ? f.feeCurrency : "EUR",
        toAccountId: f.toAccountId || null,
        toAssetId: f.toAssetId || null,
        note: f.note,
      },
      tx?.id,
    );
    setSaving(false);
    if (!res.ok) return setError(res.error);
    localStorage.setItem(LAST_ACCOUNT, f.accountId);
    if (isInterest) localStorage.setItem(WITHHOLDS(f.accountId), withheld || numbers.taxHome > 0 ? "1" : "0");
    toast(SAVED[f.type]);
    // La fila de la operación, y la de su activo en Posiciones, se resaltan un momento.
    markFresh(res.value.id, res.value.assetId, res.value.toAssetId);
    if (again) {
      // Se conservan tipo, fecha y cuenta: lo habitual es meter varias seguidas.
      set({ assetId: "", quantity: "", price: "", amount: "", fee: "", taxSource: "", taxHome: "", toQuantity: "", note: "" });
      firstField.current?.focus();
    } else closeDialog();
  };

  const remove = async () => {
    if (!tx) return;
    const res = await removeTx(tx.id);
    if (!res.ok) return setError(res.error);
    closeDialog();
    const removed = res.value;
    toast("Operación eliminada", removed ? { action: { label: "Deshacer", run: () => void restoreTx(removed) } } : {});
  };

  // Al editar se conserva el tipo de la operación aunque su cuenta ya no lo admita.
  const types = TX_TYPES.filter((t) => (account ? allowsTx(account.kind, t) : true) || (t === tx?.type && f.accountId === tx.accountId));

  return (
    <Dialog
      open
      onClose={closeDialog}
      title={tx ? `Editar ${TX_LABEL[tx.type].toLowerCase()}` : "Nueva operación"}
      width={600}
      footer={
        <>
          {tx && (
            <Btn variant="danger" className="mr-auto" onClick={remove}>
              Eliminar
            </Btn>
          )}
          {!tx && (
            <div className="mr-auto min-w-0 truncate text-[12.5px] text-ink2">
              {total && isInterest && interest ? (
                <>
                  Bruto <span className="num font-semibold text-ink">{foreign ? money(interest.gross, currency) : eur(interest.gross / fx)}</span>
                  {" · "}retención <span className="num font-semibold text-ink">{foreign ? money(interest.tax, currency) : eur(interest.tax / fx)}</span>
                </>
              ) : total && (
                <>
                  {f.type === "buy" ? "Coste total" : "Neto"}{" "}
                  <span className="num font-semibold text-ink">{foreign ? `${money(total.native, currency)} · ${eur(total.eur)}` : eur(total.eur)}</span>
                </>
              )}
            </div>
          )}
          <Btn onClick={closeDialog}>Cancelar</Btn>
          {!tx && (
            <Btn disabled={saving} onClick={() => void submit(true)} title="⌘ Intro">
              Guardar y añadir otra
            </Btn>
          )}
          <Btn variant="cta" disabled={saving} onClick={() => void submit(false)}>
            Guardar
          </Btn>
        </>
      }
    >
      <form
        className="grid gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void submit(!tx);
          }
        }}
      >
        <Pills size="sm" label="Tipo de operación" value={f.type} options={types.map((t) => [t, TX_LABEL[t]] as const)} onChange={(type) => set({ type })} />

        <div className="grid grid-cols-[150px_1fr] gap-3">
          <Field label="Fecha">
            <input ref={firstField} type="date" className="field" value={f.date} max={todayIso()} onChange={(e) => set({ date: e.target.value })} />
          </Field>
          <Field label="Cuenta">
            <select
              className="field"
              value={f.accountId}
              onChange={(e) => {
                const kind = d.accounts.get(e.target.value)?.kind;
                // Si la operación no cabe en la cuenta nueva, se pasa a la primera que sí.
                set({ accountId: e.target.value, ...(kind && !allowsTx(kind, f.type) ? { type: ACCOUNT_TX_TYPES[kind][0]! } : {}) });
              }}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
        </div>

        {needsAsset(f.type) && (
          <Field label="Activo" hint={held != null && asset ? <>Tienes <span className="priv">{units(held)}</span> en esta cuenta</> : undefined}>
            <AssetPicker value={f.assetId} onChange={(assetId) => set({ assetId })} autoFocus={!tx && !preset?.assetId} suggest={inAccount} />
          </Field>
        )}

        {isTrade && (
          <div className="grid grid-cols-3 gap-3">
            <Field label="Unidades">
              <input className="field" inputMode="decimal" value={f.quantity} onChange={(e) => set({ quantity: e.target.value })} />
            </Field>
            <Field
              label={`Precio${asset ? ` (${currency})` : ""}`}
              hint={
                closeHint != null && (
                  <button type="button" tabIndex={-1} className="underline decoration-dotted underline-offset-2 hover:text-ink" onClick={() => set({ price: String(+closeHint.toFixed(8)).replace(".", ",") })}>
                    cierre {num(closeHint, 8, 2)}
                  </button>
                )
              }
            >
              <input className="field" inputMode="decimal" value={f.price} onChange={(e) => set({ price: e.target.value })} />
            </Field>
            <Field
              label="Comisión"
              hint={
                foreign && (
                  <button type="button" tabIndex={-1} className="underline decoration-dotted underline-offset-2 hover:text-ink" onClick={() => set({ feeCurrency: f.feeCurrency === "EUR" ? currency : "EUR" })}>
                    en {f.feeCurrency === "EUR" ? "EUR" : currency}
                  </button>
                )
              }
            >
              <input className="field" inputMode="decimal" value={f.fee} onChange={(e) => set({ fee: e.target.value })} />
            </Field>
          </div>
        )}

        {isInterest && (
          <div className="grid grid-cols-[1fr_76px_1fr] gap-3">
            <Field label="Recibido en la cuenta">
              <input className="field" inputMode="decimal" value={f.amount} onChange={(e) => set({ amount: e.target.value })} />
            </Field>
            <Field label="Divisa">
              <input className="field uppercase" maxLength={3} value={f.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />
            </Field>
            <Field
              label="Retención en España"
              hint={
                <button
                  type="button"
                  tabIndex={-1}
                  className="underline decoration-dotted underline-offset-2 hover:text-ink"
                  onClick={() => {
                    setWithheld(!withheld);
                    set({ taxHome: "" });
                  }}
                >
                  {withheld ? "19 %" : "sin retención"}
                </button>
              }
            >
              <input
                className="field"
                inputMode="decimal"
                value={f.taxHome}
                placeholder={withheld && interest ? num(interest.tax, 2, 2) : "0"}
                onChange={(e) => set({ taxHome: e.target.value })}
              />
            </Field>
          </div>
        )}

        {isIncome && !isInterest && (
          <div className="grid grid-cols-[1fr_76px_1fr_1fr] gap-3">
            <Field label="Importe bruto">
              <input className="field" inputMode="decimal" value={f.amount} onChange={(e) => set({ amount: e.target.value })} />
            </Field>
            <Field label="Divisa">
              <input className="field uppercase" maxLength={3} value={f.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />
            </Field>
            <Field label="Retención en origen">
              <input className="field" inputMode="decimal" value={f.taxSource} onChange={(e) => set({ taxSource: e.target.value })} />
            </Field>
            <Field label="Retención en España">
              <input className="field" inputMode="decimal" value={f.taxHome} onChange={(e) => set({ taxHome: e.target.value })} />
            </Field>
          </div>
        )}

        {(cashOnly(f.type) || f.type === "fee") && (
          <div className="grid grid-cols-[1fr_76px] gap-3">
            <Field label="Importe">
              <input className="field" inputMode="decimal" autoFocus={!tx} value={f.amount} onChange={(e) => set({ amount: e.target.value })} />
            </Field>
            <Field label="Divisa">
              <input className="field uppercase" maxLength={3} value={f.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />
            </Field>
          </div>
        )}

        {isTransfer && (
          <>
            <div className="grid grid-cols-[1fr_1.4fr] gap-3">
              <Field label="Unidades que salen">
                <input className="field" inputMode="decimal" value={f.quantity} onChange={(e) => set({ quantity: e.target.value })} />
              </Field>
              <Field label="Cuenta de destino" hint="si cambia">
                <select className="field" value={f.toAccountId} onChange={(e) => set({ toAccountId: e.target.value })}>
                  <option value="">La misma cuenta</option>
                  {accounts
                    .filter((a) => a.id !== f.accountId && (allowsTx(a.kind, "transfer") || a.id === tx?.toAccountId))
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
              </Field>
            </div>
            <div className="grid grid-cols-[1.4fr_1fr] gap-3">
              {/* Cambiar de activo sin tributar solo se puede entre fondos de inversión. */}
              <Field label="Fondo de destino" hint={fromFund ? "si es un traspaso entre fondos" : "solo entre fondos"}>
                {fromFund ? (
                  <AssetPicker value={f.toAssetId} onChange={(toAssetId) => set({ toAssetId })} exclude={f.assetId} kind="fund" />
                ) : (
                  <div className="field flex items-center text-[12.5px] text-mute" title="Con acciones, ETF o criptomonedas, registra una venta y una compra">
                    El mismo activo: solo cambia de cuenta
                  </div>
                )}
              </Field>
              <Field label="Unidades recibidas">
                <input className="field" inputMode="decimal" disabled={!f.toAssetId} value={f.toQuantity} onChange={(e) => set({ toQuantity: e.target.value })} />
              </Field>
            </div>
            <p className="text-[12px] text-mute">Un traspaso no es una venta: el destino hereda la fecha y el coste de adquisición de lo que sale.</p>
          </>
        )}

        {foreign && !isTransfer && (
          <div className="grid grid-cols-2 gap-3">
            <Field
              label={`Cambio: 1 EUR en ${currency}`}
              hint={
                fromEur
                  ? "sale del importe en EUR"
                  : ecb === "none"
                    ? "el BCE no publica esta divisa"
                    : ecb
                      ? f.fxRate.trim()
                        ? `BCE: ${rateText(ecb.rate)} · en blanco se usa ese`
                        : `el del BCE, ${dateShort(ecb.date)}`
                      : null
              }
            >
              <input
                className="field"
                inputMode="decimal"
                placeholder={ecbRateNow != null ? rateText(ecbRateNow) : ""}
                value={fromEur ? rateText(fx) : f.fxRate}
                onChange={(e) => {
                  setEurText("");
                  set({ fxRate: e.target.value });
                }}
              />
            </Field>
            <Field label="O el importe en EUR" hint="sin comisiones">
              <input className="field" inputMode="decimal" placeholder={gross > 0 && fx > 0 ? num(gross / fx, 2, 2) : ""} value={eurText} onChange={(e) => setEurText(e.target.value)} />
            </Field>
          </div>
        )}

        <Field label="Nota" hint="opcional">
          <input className="field" value={f.note} onChange={(e) => set({ note: e.target.value })} />
        </Field>

        {error && (
          <div role="alert" className="rounded-[10px] bg-wash2 px-3 py-2 text-[13px] text-down">
            {error}
          </div>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
