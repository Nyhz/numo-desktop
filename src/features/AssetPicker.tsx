import { Search } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { addDays, todayIso } from "../../shared/dates.ts";
import { ASSET_KINDS, ASSET_KIND_LABEL, type Asset, type AssetKind } from "../../shared/types.ts";
import { probeSource, searchMarket, yahooChart, type Probe, type SearchHit } from "../data/market.ts";
import { backend, isExample, saveAsset, useApp, useHeld } from "../data/store.ts";
import { Btn, toast } from "../ui/kit.tsx";

type Item =
  | { kind: "own"; asset: Asset }
  | { kind: "market"; hit: SearchHit }
  | { kind: "fund"; isin: string }
  | { kind: "manual"; name: string };

const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;

/**
 * Dentro de un diálogo, la lista no puede vivir en su cuerpo: es una caja con
 * scroll y la recortaría, y el pie (Cancelar · Guardar) la taparía. Se cuelga del
 * propio <dialog>, que no recorta, colocada bajo el campo (o encima, si abajo no
 * cabe) y siguiéndolo si el cuerpo se desplaza. Fuera de un diálogo, va debajo tal cual.
 */
function usePlacement(input: RefObject<HTMLInputElement | null>, open: boolean) {
  const [place, setPlace] = useState<{ host: HTMLElement; style: CSSProperties } | null>(null);
  useLayoutEffect(() => {
    const el = input.current;
    const host = el?.closest("dialog");
    if (!open || !el || !host) return setPlace(null);
    const measure = () => {
      const r = el.getBoundingClientRect();
      const h = host.getBoundingClientRect();
      const below = window.innerHeight - r.bottom - 16;
      const above = r.top - 16;
      const up = below < 220 && above > below;
      const maxHeight = Math.min(288, up ? above : below);
      setPlace({
        host,
        style: up
          ? { left: r.left - h.left, width: r.width, bottom: h.bottom - r.top + 6, maxHeight }
          : { left: r.left - h.left, width: r.width, top: r.bottom - h.top + 6, maxHeight },
      });
    };
    measure();
    window.addEventListener("resize", measure);
    // En captura: llegan también los scroll del cuerpo del diálogo.
    window.addEventListener("scroll", measure, true);
    // Mientras el diálogo entra está desplazado unos píxeles: al acabar se vuelve a medir.
    host.addEventListener("animationend", measure);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      host.removeEventListener("animationend", measure);
    };
  }, [input, open]);
  return place;
}

/**
 * Elegir un activo escribiendo: primero los que ya tienes, después el mercado
 * (por nombre, símbolo o ISIN) y, si no aparece, crearlo con precio manual.
 * Con `suggest`, el campo vacío ofrece solo esos (p. ej. los de una cuenta); al
 * escribir se sigue buscando en todos.
 */
export function AssetPicker({
  value,
  onChange,
  autoFocus,
  exclude,
  suggest,
  kind,
  field,
}: {
  /** Nombre del campo, para que un error del formulario lo señale (ver `flagField`). */
  field?: string;
  value: string;
  onChange: (id: string) => void;
  autoFocus?: boolean;
  exclude?: string;
  suggest?: Set<string>;
  /** Solo activos de este tipo (el destino de un traspaso: fondos). */
  kind?: AssetKind;
}) {
  const assets = useApp((s) => (s.demo ?? s.loaded).state.assets);
  const example = useApp((s) => isExample(s));
  const held = useHeld();
  const selected = assets.find((a) => a.id === value);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState<{ name: string; kind: AssetKind; currency: string; isin: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const term = q.trim();
  const own = useMemo(() => {
    const t = term.toLowerCase();
    return assets
      .filter((a) => a.id !== exclude && (!kind || a.kind === kind))
      // Los archivados no se ofrecen de primeras, pero se encuentran al escribir su nombre.
      .filter((a) => (t ? true : (suggest ?? held).has(a.id)))
      .filter((a) => !t || a.name.toLowerCase().includes(t) || a.symbol?.toLowerCase().includes(t) || a.isin?.toLowerCase().includes(t))
      .slice(0, 8);
  }, [assets, term, exclude, held, suggest, kind]);

  // Búsqueda en el mercado, con espera para no lanzar una petición por tecla.
  useEffect(() => {
    setHits([]);
    if (!open || example || term.length < 2) return;
    let alive = true;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const found = await searchMarket(backend.httpGet, term);
        if (alive) setHits(found.filter((h) => !assets.some((a) => a.symbol === h.symbol) && (!kind || h.kind === kind)));
      } catch {
        // Sin conexión o límite de peticiones: se sigue pudiendo crear a mano.
      } finally {
        if (alive) setSearching(false);
      }
    }, 320);
    return () => {
      alive = false;
      clearTimeout(timer);
      setSearching(false);
    };
  }, [term, open, example, assets, kind]);

  // Un ISIN que no es de ningún activo tuyo: puede ser un fondo, con su valor
  // liquidativo diario (como al darlo de alta en Activos).
  const isinTerm = ISIN.test(term.toUpperCase()) && !assets.some((a) => a.isin?.toUpperCase() === term.toUpperCase()) ? term.toUpperCase() : null;
  const fundItem: Item[] = isinTerm && !example && (!kind || kind === "fund") ? [{ kind: "fund", isin: isinTerm }] : [];
  const items: Item[] = [
    ...own.map((asset) => ({ kind: "own", asset }) as Item),
    ...(kind === "fund" ? fundItem : []),
    ...hits.map((hit) => ({ kind: "market", hit }) as Item),
    ...(kind !== "fund" ? fundItem : []),
    ...(term.length >= 2 ? [{ kind: "manual", name: term } as Item] : []),
  ];
  useEffect(() => setCursor(0), [term]);
  const listOpen = open && (items.length > 0 || searching);
  const place = usePlacement(input, listOpen && !manual);

  const pick = (id: string) => {
    onChange(id);
    setOpen(false);
    setQ("");
    setManual(null);
  };

  const choose = async (it: Item) => {
    if (it.kind === "own") return pick(it.asset.id);
    if (it.kind === "fund") {
      setBusy(true);
      try {
        // fundinfo y, si no lo tiene, FT: las mismas fuentes que en Activos.
        let source: "fundinfo" | "ft" = "fundinfo";
        let probe: Probe;
        try {
          probe = await probeSource(backend.httpGet, { priceSource: "fundinfo", symbol: null, isin: it.isin, currency: "EUR" });
        } catch {
          source = "ft";
          probe = await probeSource(backend.httpGet, { priceSource: "ft", symbol: null, isin: it.isin, currency: "EUR" });
        }
        const res = await saveAsset({ name: probe.name ?? it.isin, kind: "fund", symbol: probe.code ?? null, isin: it.isin, currency: probe.currency, priceSource: source });
        if (res.ok) pick(res.value.id);
        else toast(res.error, { tone: "error" });
      } catch (e) {
        toast(`Ni fundinfo ni FT dan precio para ${it.isin}: ${e instanceof Error ? e.message : e}. Créalo con precio manual o revisa el ISIN.`, { tone: "error" });
      } finally {
        setBusy(false);
      }
      return;
    }
    if (it.kind === "manual") {
      const isin = ISIN.test(it.name.toUpperCase());
      setOpen(false);
      return setManual({ name: isin ? "" : it.name, kind: "fund", currency: "EUR", isin: isin ? it.name.toUpperCase() : "" });
    }
    // Del mercado: hace falta una consulta más para saber en qué divisa cotiza.
    setBusy(true);
    try {
      const quote = await yahooChart(backend.httpGet, it.hit.symbol, addDays(todayIso(), -10), todayIso());
      const res = await saveAsset({
        name: it.hit.name,
        kind: it.hit.kind,
        symbol: it.hit.symbol,
        isin: ISIN.test(term.toUpperCase()) ? term.toUpperCase() : null,
        currency: quote.currency,
        priceSource: "yahoo",
      });
      if (res.ok) pick(res.value.id);
      else toast(res.error, { tone: "error" });
    } catch (e) {
      toast(`No se pudo consultar ${it.hit.symbol}: ${e instanceof Error ? e.message : e}. Prueba otra vez o créalo con precio manual.`, { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  if (manual) {
    const create = async () => {
      const res = await saveAsset({ ...manual, symbol: null, isin: manual.isin || null, priceSource: "manual" });
      if (res.ok) pick(res.value.id);
      else toast(res.error, { tone: "error" });
    };
    return (
      <div className="rounded-xl border border-line2 p-3">
        <div className="mb-2 text-[12px] text-ink2">Activo nuevo con precio manual</div>
        <div className="grid grid-cols-[1fr_120px_76px] gap-2">
          <input className="field" placeholder="Nombre" autoFocus value={manual.name} onChange={(e) => setManual({ ...manual, name: e.target.value })} />
          <select className="field" value={manual.kind} onChange={(e) => setManual({ ...manual, kind: e.target.value as AssetKind })}>
            {ASSET_KINDS.map((k) => (
              <option key={k} value={k}>
                {ASSET_KIND_LABEL[k]}
              </option>
            ))}
          </select>
          <input className="field uppercase" placeholder="EUR" maxLength={3} value={manual.currency} onChange={(e) => setManual({ ...manual, currency: e.target.value.toUpperCase() })} />
        </div>
        <div className="mt-2 flex gap-2">
          <input className="field uppercase" placeholder="ISIN (opcional)" maxLength={12} value={manual.isin} onChange={(e) => setManual({ ...manual, isin: e.target.value.toUpperCase() })} />
          <Btn onClick={() => setManual(null)}>Cancelar</Btn>
          <Btn variant="cta" onClick={create}>
            Crear activo
          </Btn>
        </div>
      </div>
    );
  }

  const list = (
    <ul
      id="asset-options"
      role="listbox"
      className={`pop pop-left z-20 overflow-y-auto rounded-xl border border-line2 bg-raised p-1 ${place ? "absolute" : "absolute mt-1.5 max-h-72 w-full"}`}
      style={{ boxShadow: "var(--shadow-pop)", ...place?.style, ...(place?.style.bottom != null && { transformOrigin: "bottom left" }) }}
    >
      {items.map((it, i) => {
        const first = i === 0 || items[i - 1]!.kind !== it.kind;
        return (
          <li key={i} role="option" aria-selected={i === cursor}>
            {first && it.kind !== "manual" && (
              <div className="px-3 pt-1.5 pb-0.5 text-[11.5px] text-mute">{it.kind === "own" ? "Tus activos" : it.kind === "fund" ? "Fondo de inversión" : "En el mercado"}</div>
            )}
            <button
              type="button"
              className={`flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left ${i === cursor ? "bg-wash2" : "hover:bg-wash"}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setCursor(i)}
              onClick={() => void choose(it)}
            >
              {it.kind === "own" && (
                <>
                  <span className="truncate">{it.asset.name}</span>
                  <span className="ml-auto shrink-0 text-[12px] text-mute">{[it.asset.symbol, it.asset.isin, it.asset.currency].filter(Boolean).join("  ")}</span>
                </>
              )}
              {it.kind === "market" && (
                <>
                  <span className="truncate">{it.hit.name}</span>
                  <span className="ml-auto shrink-0 text-[12px] text-mute">{[it.hit.symbol, it.hit.exchange, ASSET_KIND_LABEL[it.hit.kind]].filter(Boolean).join("  ")}</span>
                </>
              )}
              {it.kind === "fund" && (
                <>
                  <span className="truncate">Fondo {it.isin}</span>
                  <span className="ml-auto shrink-0 text-[12px] text-mute">valor liquidativo diario</span>
                </>
              )}
              {it.kind === "manual" && <span className="text-ink2">Crear «{it.name}» con precio manual</span>}
            </button>
          </li>
        );
      })}
      {searching && <li className="px-3 py-1.5 text-[12px] text-mute">Buscando en el mercado…</li>}
    </ul>
  );

  return (
    <div className="relative">
      <Search size={14} className="pointer-events-none absolute top-2.5 left-3 text-mute" />
      <input
        ref={input}
        className="field pl-9"
        autoFocus={autoFocus}
        data-autofocus={autoFocus ? "" : undefined}
        data-field={field}
        role="combobox"
        aria-expanded={open}
        aria-controls="asset-options"
        placeholder={selected ? selected.name : "Nombre, símbolo o ISIN"}
        value={open ? q : (selected?.name ?? "")}
        disabled={busy}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setCursor((c) => Math.min(items.length - 1, c + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setCursor((c) => Math.max(0, c - 1));
          } else if (e.key === "Enter" && open && items[cursor]) {
            e.preventDefault();
            void choose(items[cursor]!);
          } else if (e.key === "Escape" && open) {
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {listOpen && (place ? createPortal(list, place.host) : list)}
    </div>
  );
}