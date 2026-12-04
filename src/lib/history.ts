import { ACCOUNT_KIND_LABEL, ASSET_KIND_LABEL, PRICE_SOURCE_LABEL, TX_LABEL, type Account, type Asset, type TxType } from "../../shared/types.ts";
import type { Change, LoggedTable } from "../data/backend.ts";
import { dateShort, num } from "./format.ts";

// Cómo se cuenta un cambio del historial a una persona: qué registro era, qué se
// hizo con él y, si se editó, qué campos cambiaron y de qué a qué.

type Names = { accounts: Map<string, Account>; assets: Map<string, Asset> };
type Row = Record<string, unknown>;

/** Nombre del tipo de registro y cómo se dice que es nuevo, que se editó o que se eliminó. */
const KIND: Record<LoggedTable, [noun: string, created: string, edited: string, deleted: string]> = {
  accounts: ["Cuenta", "nueva", "editada", "eliminada"],
  assets: ["Activo", "nuevo", "editado", "eliminado"],
  txs: ["Operación", "nueva", "editada", "eliminada"],
  goals: ["Bloque del plan", "nuevo", "editado", "eliminado"],
  properties: ["Inmueble", "nuevo", "editado", "eliminado"],
  mortgages: ["Hipoteca", "nueva", "editada", "eliminada"],
  mortgage_events: ["Movimiento de hipoteca", "nuevo", "editado", "eliminado"],
  property_valuations: ["Valoración", "nueva", "editada", "eliminada"],
  foreign_filings: ["Declaración presentada", "nueva", "editada", "eliminada"],
  year_closings: ["Ejercicio", "cerrado", "actualizado", "reabierto"],
};

const FIELD: Record<string, string> = {
  date: "fecha",
  type: "tipo",
  accountId: "cuenta",
  assetId: "activo",
  quantity: "unidades",
  price: "precio",
  amount: "importe",
  currency: "divisa",
  fxRate: "cambio",
  fee: "comisión",
  feeCurrency: "divisa de la comisión",
  taxSource: "retención en origen",
  taxHome: "retención en España",
  toAccountId: "cuenta de destino",
  toAssetId: "activo de destino",
  toQuantity: "unidades recibidas",
  note: "nota",
  name: "nombre",
  institution: "entidad",
  kind: "tipo",
  color: "color",
  country: "país",
  archived: "archivada",
  trackCash: "lleva efectivo",
  symbol: "símbolo",
  isin: "ISIN",
  priceSource: "fuente de precios",
  goalId: "bloque del plan",
  planExcluded: "fuera del plan",
  taxCountry: "país de retención",
  targetPct: "objetivo",
  sortOrder: "orden",
  address: "dirección",
  purchaseDate: "fecha de compra",
  purchasePrice: "precio de compra",
  purchaseCosts: "gastos de compra",
  lender: "entidad",
  principal: "capital",
  rateType: "tipo de interés",
  ratePct: "interés",
  termMonths: "plazo en meses",
  firstPaymentDate: "primera cuota",
  value: "valor",
  mode: "modo",
  year: "ejercicio",
  model: "modelo",
};
/** Campos que no se enseñan al comparar: no los cambia el usuario o no caben en una línea. */
const HIDDEN = new Set(["id", "createdAt", "closedAt", "figures", "blocks", "items", "propertyId", "mortgageId"]);

const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

function show(field: string, v: unknown, names: Names): string {
  if (v == null || v === "") return "—";
  if (typeof v === "boolean") return v ? "sí" : "no";
  if (field === "accountId" || field === "toAccountId") return names.accounts.get(String(v))?.name ?? "una cuenta que ya no existe";
  if (field === "assetId" || field === "toAssetId") return names.assets.get(String(v))?.name ?? "un activo que ya no existe";
  if (field === "goalId") return "otro bloque";
  if (field === "type" && String(v) in TX_LABEL) return TX_LABEL[v as TxType];
  if (field === "kind") return (ACCOUNT_KIND_LABEL as Record<string, string>)[String(v)] ?? (ASSET_KIND_LABEL as Record<string, string>)[String(v)] ?? String(v);
  if (field === "priceSource") return (PRICE_SOURCE_LABEL as Record<string, string>)[String(v)] ?? String(v);
  if (isDate(v)) return dateShort(v);
  if (typeof v === "number") return num(v, 8);
  return String(v);
}

/** El registro en pocas palabras: «Compra · Vanguard FTSE All-World · 12 mar 2024». */
function subject(table: LoggedTable, row: Row, names: Names): string {
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  switch (table) {
    case "txs": {
      const asset = names.assets.get(text(row.assetId))?.name;
      const account = names.accounts.get(text(row.accountId))?.name;
      return [TX_LABEL[row.type as TxType] ?? text(row.type), asset ?? account, isDate(row.date) ? dateShort(row.date) : ""].filter(Boolean).join(" · ");
    }
    case "mortgages":
      return text(row.lender) || "sin entidad";
    case "mortgage_events":
    case "property_valuations":
      return isDate(row.date) ? dateShort(row.date) : "";
    case "foreign_filings":
      return `modelo ${text(row.model)} de ${row.year}`;
    case "year_closings":
      return String(row.year ?? "");
    default:
      return text(row.name);
  }
}

export type Described = {
  /** «Operación editada». */
  title: string;
  /** De qué registro se trata. */
  subject: string;
  /** Si se editó: campo, valor de antes y valor de después. */
  fields: Array<{ label: string; was: string; now: string; money: boolean }>;
};

const MONEY = new Set(["quantity", "price", "amount", "fee", "taxSource", "taxHome", "toQuantity", "purchasePrice", "purchaseCosts", "principal", "value", "targetPct", "ratePct", "fxRate"]);

export function describeChange(c: Change, names: Names): Described {
  const [noun, created, edited, deleted] = KIND[c.table];
  const row = c.after ?? c.before ?? {};
  const fields: Described["fields"] = [];
  if (c.action === "update" && c.before && c.after) {
    for (const key of Object.keys(c.after)) {
      if (HIDDEN.has(key) || JSON.stringify(c.before[key] ?? null) === JSON.stringify(c.after[key] ?? null)) continue;
      fields.push({ label: FIELD[key] ?? key, was: show(key, c.before[key], names), now: show(key, c.after[key], names), money: MONEY.has(key) });
    }
  }
  return { title: `${noun} ${c.action === "insert" ? created : c.action === "delete" ? deleted : edited}`, subject: subject(c.table, row, names), fields };
}

/** 2026-12-04T09:14:33.120Z → «4 dic 2026 · 10:14», en la hora de este equipo. */
export function whenChanged(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return `${dateShort(iso)} · ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export type ChangeGroup = { batch: number; at: string; changes: Change[] };

/** Lo que se guardó de una vez (una importación, un borrado con todo lo que arrastra) va junto. */
export function groupChanges(changes: Change[]): ChangeGroup[] {
  const out: ChangeGroup[] = [];
  for (const c of changes) {
    const last = out[out.length - 1];
    if (last && last.batch === c.batch) last.changes.push(c);
    else out.push({ batch: c.batch, at: c.at, changes: [c] });
  }
  return out;
}

/** Resumen de un grupo grande: «120 operaciones nuevas, 3 activos nuevos». */
export function summarize(changes: Change[]): string {
  const counts = new Map<string, number>();
  for (const c of changes) {
    const [noun, created, edited, deleted] = KIND[c.table];
    const key = `${noun} ${c.action === "insert" ? created : c.action === "delete" ? deleted : edited}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([what, n]) => `${n} × ${what.toLowerCase()}`).join(", ");
}
