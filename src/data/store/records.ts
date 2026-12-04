// Los registros del usuario: cuentas, activos, operaciones, plan e inmuebles.
// Cada función valida, guarda y devuelve un `Result`; ninguna pantalla escribe por su cuenta.

import { closedYearOf, closedYears } from "../../../shared/engine/closing.ts";
import { accountKey, assetKey, type ImportPlan } from "../../../shared/csv.ts";
import { grossFromNet } from "../../../shared/engine/reports.ts";
import { withholdingRate } from "../../../shared/engine/tax.ts";
import { accountInput, assetInput, firstIssue, goalInput, mortgageEventInput, mortgageInput, propertyInput, txInput, valuationInput } from "../../../shared/schema.ts";
import { SOURCE_BY_ISIN, holdsCash } from "../../../shared/types.ts";
import type { Account, AppState, Asset, Goal, Mortgage, MortgageEvent, Property, PropertyValuation, Tx } from "../../../shared/types.ts";
import { reduce, type Op } from "../backend.ts";
import { fxOn } from "../market.ts";
import { attempt, backend, commit, commitNow, current, exclusive, fail, failIssue, isExample, newId, s, setScope, type Result } from "./core.ts";
import { syncSoon } from "./prices.ts";

// ── Cuentas ────────────────────────────────────────────────────────────────

export function saveAccount(input: unknown, id?: string): Promise<Result<Account>> {
  const parsed = accountInput.safeParse(input);
  if (!parsed.success) return Promise.resolve(failIssue(parsed.error));
  const { accounts } = current().state;
  const before = id ? accounts.find((a) => a.id === id) : undefined;
  if (id && !before) return Promise.resolve(fail("La cuenta ya no existe"));
  if (accounts.some((a) => a.id !== id && accountKey(a.name) === accountKey(parsed.data.name)))
    return Promise.resolve(fail("Ya hay una cuenta con ese nombre"));
  // El color se asigna una vez y acompaña a la cuenta para siempre.
  const used = new Set(accounts.map((a) => a.color));
  const color = before?.color ?? [1, 2, 3, 4, 5, 6, 7, 8].find((c) => !used.has(c)) ?? 0;
  const row: Account = {
    ...parsed.data,
    // Solo el fondo de emergencia lleva efectivo: es su saldo. Las demás siguen inversiones.
    trackCash: holdsCash(parsed.data.kind),
    id: id ?? newId(),
    color,
    createdAt: before?.createdAt ?? new Date().toISOString(),
  };
  return attempt(async () => {
    await commit([{ op: "putAccount", row }]);
    return row;
  });
}

export function removeAccount(id: string): Promise<Result> {
  // Borrar la cuenta se lleva sus operaciones: las de un ejercicio cerrado no se van sin reabrirlo.
  const { txs, closings } = current().state;
  const closed = closedYears(closings);
  const years = [...new Set(txs.filter((t) => t.accountId === id || t.toAccountId === id).map((t) => +t.date.slice(0, 4)))].filter((y) => closed.has(y)).sort();
  if (years.length) return Promise.resolve(fail(`La cuenta tiene operaciones en ${years.length === 1 ? "un ejercicio cerrado" : "ejercicios cerrados"} (${years.join(", ")}). Reábrelo en Informes antes de borrarla.`));
  return attempt(async () => {
    await commit([{ op: "delAccount", id }]);
    if (s.scope?.includes(id)) setScope(s.scope.filter((x) => x !== id));
  });
}

// ── Activos ────────────────────────────────────────────────────────────────

export function saveAsset(input: unknown, id?: string): Promise<Result<Asset>> {
  const parsed = assetInput.safeParse(input);
  if (!parsed.success) return Promise.resolve(failIssue(parsed.error));
  const before = id ? current().state.assets.find((a) => a.id === id) : undefined;
  if (id && !before) return Promise.resolve(fail("El activo ya no existe"));
  const d = parsed.data;
  const raw = (input ?? {}) as Record<string, unknown>;
  const row: Asset = {
    ...d,
    // El formulario de activo no toca el plan: se conserva lo que hubiera.
    goalId: "goalId" in raw ? d.goalId : (before?.goalId ?? null),
    planExcluded: "planExcluded" in raw ? d.planExcluded : (before?.planExcluded ?? false),
    // Igual con el país de retención: quien no lo envía, no lo cambia.
    taxCountry: "taxCountry" in raw ? d.taxCountry : (before?.taxCountry ?? null),
    symbol: d.symbol || null,
    isin: d.isin || null,
    // Cada fuente necesita su dato: unas el ISIN, otras su código. Sin él, manual.
    priceSource: d.priceSource === "manual" || d.priceSource === "indexa" ? d.priceSource : (SOURCE_BY_ISIN[d.priceSource] ? d.isin : d.symbol) ? d.priceSource : "manual",
    id: id ?? newId(),
    createdAt: before?.createdAt ?? new Date().toISOString(),
  };
  const ops: Op[] = [{ op: "putAsset", row }];
  if (before && row.priceSource !== "manual") {
    const code = (a: Asset) => (SOURCE_BY_ISIN[a.priceSource] ? a.isin : a.symbol) ?? "";
    const moved = before.priceSource !== row.priceSource;
    // Corregir el código dentro de la misma fuente, o cambiar la divisa, invalida lo guardado.
    // Cambiar de fuente no: el histórico sigue valiendo y la nueva lo continúa.
    if (before.currency !== row.currency || (!moved && code(before) !== code(row))) {
      ops.push({ op: "prices", assetId: row.id, points: [], replace: true });
      ops.push({ op: "splits", assetId: row.id, points: [] });
    }
    if (moved || before.currency !== row.currency || code(before) !== code(row)) {
      ops.push({ op: "meta", key: `fetched:asset:${row.id}`, value: "" });
      ops.push({ op: "meta", key: `failed:asset:${row.id}`, value: "" });
    }
  }
  return attempt(async () => {
    await commit(ops);
    return row;
  });
}

export function removeAsset(id: string): Promise<Result> {
  const n = current().state.txs.filter((t) => t.assetId === id || t.toAssetId === id).length;
  if (n) return Promise.resolve(fail(`El activo aparece en ${n} operaciones. Bórralas antes.`));
  return attempt(() => commit([{ op: "delAsset", id }]));
}

export function setPrice(assetId: string, date: string, close: number | null): Promise<Result> {
  return attempt(() =>
    commit([close == null ? { op: "delPrice", assetId, date } : { op: "prices", assetId, points: [[date, close]] }]),
  );
}

// ── Operaciones ────────────────────────────────────────────────────────────

function checkTx(t: ReturnType<typeof txInput.parse>, state: AppState): string | null {
  const account = state.accounts.find((a) => a.id === t.accountId);
  if (!account) return "La cuenta no existe";
  if (t.assetId && !state.assets.some((a) => a.id === t.assetId)) return "El activo no existe";
  if (t.toAccountId && !state.accounts.some((a) => a.id === t.toAccountId)) return "La cuenta de destino no existe";
  if (t.toAssetId && !state.assets.some((a) => a.id === t.toAssetId)) return "El activo de destino no existe";
  // El fondo de emergencia no se invierte: nada de lo que se compre puede salir de él.
  if (account.kind === "emergency" && (t.type === "buy" || t.type === "sell" || t.type === "dividend"))
    return `«${account.name}» es un fondo de emergencia: solo admite ingresos, retiradas e intereses. Registra la operación en la cuenta donde la hiciste.`;
  // El único efectivo que se lleva es el del fondo de emergencia.
  if ((t.type === "deposit" || t.type === "withdrawal" || t.type === "interest") && !holdsCash(account.kind))
    return `«${account.name}» no lleva efectivo: los ingresos, retiradas e intereses solo se registran en el fondo de emergencia.`;
  if (t.type === "transfer" && (t.toAccountId ?? t.accountId) === t.accountId && (t.toAssetId ?? t.assetId) === t.assetId)
    return "El traspaso tiene el mismo origen y destino";
  // Cambiar de activo sin tributar solo es posible entre fondos de inversión. Mover
  // el mismo activo de una cuenta a otra (cambiar de bróker) sí vale para todo.
  if (t.type === "transfer" && t.toAssetId && t.toAssetId !== t.assetId) {
    const kind = (id: string | null) => state.assets.find((a) => a.id === id)?.kind;
    if (kind(t.assetId) !== "fund" || kind(t.toAssetId) !== "fund")
      return "Solo se puede traspasar de un fondo de inversión a otro. Con acciones, ETF o criptomonedas, registra una venta y una compra.";
  }
  return null;
}

/**
 * Aviso para lo que toca un ejercicio cerrado: sus cifras quedaron guardadas al
 * cerrarlo y un cambio las altera. No lo impide; pide que sea a propósito.
 */
const closedNotice = (year: number): Result<never> =>
  fail(`El ejercicio ${year} está cerrado: este cambio altera las cifras con las que lo cerraste. Guarda otra vez si es lo que quieres.`, "date", "closed");

/**
 * Guarda una operación. Si cae en un ejercicio cerrado (o sale de uno al cambiarle
 * la fecha) no se guarda a la primera: devuelve el aviso con `code: "closed"` y
 * hay que repetirlo con `closedOk`.
 */
export function saveTx(input: unknown, id?: string, opts: { closedOk?: boolean } = {}): Promise<Result<Tx>> {
  const parsed = txInput.safeParse(input);
  if (!parsed.success) return Promise.resolve(failIssue(parsed.error));
  const state = current().state;
  const problem = checkTx(parsed.data, state);
  if (problem) return Promise.resolve(fail(problem));
  const before = id ? state.txs.find((t) => t.id === id) : undefined;
  if (id && !before) return Promise.resolve(fail("La operación ya no existe"));
  const closed = opts.closedOk ? null : closedYearOf(state.closings, parsed.data.date, before?.date);
  if (closed != null) return Promise.resolve(closedNotice(closed));
  const row: Tx = {
    ...parsed.data,
    id: id ?? newId(),
    createdAt: before?.createdAt ?? new Date().toISOString(),
  };
  return attempt(async () => {
    await commit([{ op: "putTx", row }]);
    syncSoon();
    return row;
  });
}

/** Borra y devuelve la operación para poder deshacerlo. Con las de un ejercicio cerrado, como `saveTx`. */
export function removeTx(id: string, opts: { closedOk?: boolean } = {}): Promise<Result<Tx | null>> {
  const { txs, closings } = current().state;
  const tx = txs.find((t) => t.id === id) ?? null;
  const closed = opts.closedOk ? null : closedYearOf(closings, tx?.date);
  if (closed != null) return Promise.resolve(closedNotice(closed));
  return attempt(async () => {
    await commit([{ op: "delTx", id }]);
    return tx;
  });
}

export const restoreTx = (tx: Tx): Promise<Result> => attempt(() => commit([{ op: "putTx", row: tx }]));

/**
 * Intereses apuntados antes de que el formulario dedujera la retención: lo que
 * llegó a la cuenta quedó como bruto y sin retención. Solo los de cuentas que
 * retienen (`withholds`); los de las que no, ya están bien. Los de un ejercicio
 * cerrado no se ofrecen: un arreglo en bloque no toca años cerrados.
 */
export const interestsWithoutTax = (state: AppState, withholds: (accountId: string) => boolean): Tx[] => {
  const closed = closedYears(state.closings);
  return state.txs.filter((t) => t.type === "interest" && (t.amount ?? 0) > 0 && !t.taxSource && !t.taxHome && withholds(t.accountId) && !closed.has(+t.date.slice(0, 4)));
};

/**
 * Toma lo apuntado en esos intereses como lo recibido y deduce el bruto y la
 * retención de su fecha (el 19 % desde 2016), como hace hoy el formulario. Todo o nada; devuelve las
 * operaciones como estaban, para poder deshacerlo.
 */
export function grossUpInterests(ids: string[]): Promise<Result<Tx[]>> {
  return attempt(() =>
    exclusive(async () => {
      const want = new Set(ids);
      const closed = closedYears(current().state.closings);
      const before = current().state.txs.filter((t) => want.has(t.id) && t.type === "interest" && !t.taxSource && !t.taxHome && (t.amount ?? 0) > 0 && !closed.has(+t.date.slice(0, 4)));
      await commitNow(
        before.map((t) => {
          const { gross, tax } = grossFromNet(t.amount ?? 0, withholdingRate(t.date));
          return { op: "putTx", row: { ...t, amount: gross, taxHome: tax } } satisfies Op;
        }),
      );
      syncSoon();
      return before;
    }),
  );
}

export const restoreTxs = (txs: Tx[]): Promise<Result> =>
  attempt(async () => {
    await commit(txs.map((row) => ({ op: "putTx", row }) satisfies Op));
    syncSoon();
  });

/** Importa un CSV ya analizado. Todo o nada: un error en una línea no guarda ninguna. */
/**
 * Importa un plan (ver `planImport`, que hay que calcular justo antes con el
 * estado de ese momento). Todo o nada. Las operaciones idénticas a una que ya
 * existe se saltan: reimportar un archivo no duplica nada.
 */
export async function importPlan(plan: ImportPlan): Promise<Result<{ imported: number; skipped: number }>> {
  const state = current().state;
  const ops: Op[] = [];
  const now = Date.now();

  const accounts = new Map(state.accounts.map((a) => [accountKey(a.name), a]));
  const used = new Set(state.accounts.map((a) => a.color));
  for (const a of plan.newAccounts) {
    if (accounts.has(accountKey(a.name))) continue;
    const color = [1, 2, 3, 4, 5, 6, 7, 8].find((c) => !used.has(c)) ?? 0;
    used.add(color);
    const row: Account = { ...a, trackCash: holdsCash(a.kind), id: newId(), color, createdAt: new Date(now).toISOString() };
    accounts.set(accountKey(a.name), row);
    ops.push({ op: "putAccount", row });
  }

  const assets = new Map<string, string>();
  const index = (a: Asset) => {
    if (a.isin) assets.set(`isin:${a.isin.toUpperCase()}`, a.id);
    if (a.symbol) assets.set(`sym:${a.symbol.toUpperCase()}`, a.id);
    assets.set(assetKey({ name: a.name }), a.id);
  };
  state.assets.forEach(index);
  for (const { key, ...a } of plan.newAssets) {
    if (assets.has(key)) continue;
    const row: Asset = { ...a, id: newId(), createdAt: new Date(now).toISOString() };
    index(row);
    assets.set(key, row.id);
    ops.push({ op: "putAsset", row });
  }
  // Con ISIN, solo por ISIN; sin él, por símbolo y, si no, por nombre.
  const assetId = (ref: { isin: string; symbol: string; name: string } | null) =>
    !ref ? null : /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(ref.isin.toUpperCase()) ? (assets.get(assetKey(ref)) ?? null) : (assets.get(assetKey(ref)) ?? assets.get(assetKey({ name: ref.name })) ?? null);
  // Huella de una operación para reconocer las que ya están.
  const print = (t: { date: string; type: string; accountId: string; assetId: string | null; quantity: number | null; price: number | null; amount: number | null; toAssetId: string | null; toQuantity: number | null }) =>
    [t.date, t.type, t.accountId, t.assetId, t.quantity, t.price, t.amount, t.toAssetId, t.toQuantity].join("|");
  // Cuántas veces está ya cada operación: dos compras iguales el mismo día dentro
  // del archivo son dos compras; solo se salta lo que ya estaba antes de importar.
  const existing = new Map<string, number>();
  for (const t of state.txs) existing.set(print(t), (existing.get(print(t)) ?? 0) + 1);
  let skipped = 0;

  const draft = reduce({ state, meta: {} }, ops).state;
  const rates = new Map<string, number>();
  let n = 0;
  for (const r of plan.rows) {
    let fxRate = r.currency === "EUR" ? 1 : r.fxRate;
    if (fxRate == null) {
      const k = `${r.currency}|${r.date}`;
      if (!rates.has(k)) {
        const hit = await fxOn(draft, isExample() ? null : backend.httpGet, r.currency, r.date);
        if (!hit) return fail(`Línea ${r.line}: falta el cambio de ${r.currency} y el BCE no lo publica`);
        rates.set(k, hit.rate);
        ops.push(...hit.ops);
      }
      fxRate = rates.get(k)!;
    }
    const parsed = txInput.safeParse({
      date: r.date,
      type: r.type,
      accountId: accounts.get(accountKey(r.account))?.id ?? "",
      assetId: assetId(r.asset),
      quantity: r.quantity,
      price: r.price,
      amount: r.amount,
      currency: r.currency,
      fxRate,
      fee: r.fee,
      feeCurrency: r.feeCurrency,
      taxSource: r.taxSource,
      taxHome: r.taxHome,
      toAccountId: r.toAccount ? (accounts.get(accountKey(r.toAccount))?.id ?? null) : null,
      toAssetId: assetId(r.toAsset),
      toQuantity: r.toQuantity,
      note: r.note,
    });
    if (!parsed.success) return fail(`Línea ${r.line}: ${firstIssue(parsed.error)}`);
    const problem = checkTx(parsed.data, draft);
    if (problem) return fail(`Línea ${r.line}: ${problem}`);
    const key = print(parsed.data);
    const left = existing.get(key) ?? 0;
    if (left > 0) {
      existing.set(key, left - 1);
      skipped++;
      continue;
    }
    // Lo que ya estaba se salta; lo nuevo no entra en un ejercicio cerrado sin reabrirlo.
    const closed = closedYearOf(state.closings, parsed.data.date);
    if (closed != null) return fail(`Línea ${r.line}: el ejercicio ${closed} está cerrado. Reábrelo en Informes para importar operaciones de ese año.`);
    // createdAt creciente: conserva el orden del archivo dentro de un mismo día.
    ops.push({
      op: "putTx",
      row: { ...parsed.data, id: newId(), createdAt: new Date(now + n++).toISOString() },
    });
  }
  // Quien importa decide cuándo actualizar precios (normalmente al terminar todos los archivos).
  return attempt(async () => {
    await commit(ops);
    return { imported: n, skipped };
  });
}

// ── Plan ───────────────────────────────────────────────────────────────────

export function saveGoal(input: unknown, id?: string): Promise<Result<Goal>> {
  const parsed = goalInput.safeParse(input);
  if (!parsed.success) return Promise.resolve(failIssue(parsed.error));
  const { goals } = current().state;
  const before = id ? goals.find((g) => g.id === id) : undefined;
  if (id && !before) return Promise.resolve(fail("El bloque ya no existe"));
  if (goals.some((g) => g.id !== id && g.name.trim().toLowerCase() === parsed.data.name.toLowerCase()))
    return Promise.resolve(fail("Ya hay un bloque con ese nombre"));
  const used = new Set(goals.map((g) => g.color));
  const row: Goal = {
    ...parsed.data,
    id: id ?? newId(),
    color: before?.color ?? [1, 2, 3, 4, 5, 6, 7, 8].find((c) => !used.has(c)) ?? 0,
    sortOrder: before?.sortOrder ?? goals.reduce((m, g) => Math.max(m, g.sortOrder), -1) + 1,
    createdAt: before?.createdAt ?? new Date().toISOString(),
  };
  return attempt(async () => {
    await commit([{ op: "putGoal", row }]);
    return row;
  });
}

export const removeGoal = (id: string): Promise<Result> => attempt(() => commit([{ op: "delGoal", id }]));

/**
 * Deja los bloques en el orden de `ids`; solo se guardan los que cambian de sitio.
 * Lee los bloques en su turno, para no pisar un peso que se esté guardando a la vez.
 */
export function reorderGoals(ids: string[]): Promise<Result> {
  return attempt(() =>
    exclusive(() => {
      const { goals } = current().state;
      const ops: Op[] = [];
      ids.forEach((id, sortOrder) => {
        const g = goals.find((x) => x.id === id);
        if (g && g.sortOrder !== sortOrder) ops.push({ op: "putGoal", row: { ...g, sortOrder } });
      });
      return commitNow(ops);
    }),
  );
}

/** Asigna un activo a un bloque, lo deja sin asignar (null) o lo saca del plan. */
export function assignAsset(assetId: string, goalId: string | null, planExcluded: boolean): Promise<Result> {
  const asset = current().state.assets.find((a) => a.id === assetId);
  if (!asset) return Promise.resolve(fail("El activo ya no existe"));
  return attempt(() => commit([{ op: "putAsset", row: { ...asset, goalId: planExcluded ? null : goalId, planExcluded } }]));
}

// ── Inmuebles ──────────────────────────────────────────────────────────────

/**
 * Guarda el inmueble y su hipoteca en un solo paso. `mortgage: null` significa
 * sin hipoteca (y borra la que hubiera, con sus eventos).
 */
export function saveProperty(input: unknown, mortgage: unknown | null, id?: string): Promise<Result<Property>> {
  const parsed = propertyInput.safeParse(input);
  if (!parsed.success) return Promise.resolve(failIssue(parsed.error));
  const state = current().state;
  const before = id ? state.properties.find((p) => p.id === id) : undefined;
  if (id && !before) return Promise.resolve(fail("El inmueble ya no existe"));
  const row: Property = { ...parsed.data, id: id ?? newId(), createdAt: before?.createdAt ?? new Date().toISOString() };
  const ops: Op[] = [{ op: "putProperty", row }];
  const existing = state.mortgages.find((m) => m.propertyId === row.id);
  if (mortgage == null) {
    if (existing) ops.push({ op: "delMortgage", id: existing.id });
  } else {
    const m = mortgageInput.safeParse(mortgage);
    if (!m.success) return Promise.resolve(failIssue(m.error));
    if (m.data.principal > row.purchasePrice * 1.5) return Promise.resolve(fail("El capital de la hipoteca es mucho mayor que el precio de compra: revisa las cifras"));
    const mrow: Mortgage = { ...m.data, id: existing?.id ?? newId(), propertyId: row.id, createdAt: existing?.createdAt ?? new Date().toISOString() };
    ops.push({ op: "putMortgage", row: mrow });
  }
  return attempt(async () => {
    await commit(ops);
    return row;
  });
}

export const removeProperty = (id: string): Promise<Result> => attempt(() => commit([{ op: "delProperty", id }]));

export function saveMortgageEvent(mortgageId: string, input: unknown, id?: string): Promise<Result<MortgageEvent>> {
  const parsed = mortgageEventInput.safeParse(input);
  if (!parsed.success) return Promise.resolve(failIssue(parsed.error));
  const state = current().state;
  const mortgage = state.mortgages.find((m) => m.id === mortgageId);
  if (!mortgage) return Promise.resolve(fail("La hipoteca ya no existe"));
  if (parsed.data.date < mortgage.firstPaymentDate && parsed.data.type !== "rate_change")
    return Promise.resolve(fail("La fecha es anterior a la primera cuota"));
  const before = id ? state.mortgageEvents.find((e) => e.id === id) : undefined;
  const row: MortgageEvent = { ...parsed.data, id: id ?? newId(), mortgageId, createdAt: before?.createdAt ?? new Date().toISOString() };
  return attempt(async () => {
    await commit([{ op: "putMortgageEvent", row }]);
    return row;
  });
}
export const removeMortgageEvent = (id: string): Promise<Result> => attempt(() => commit([{ op: "delMortgageEvent", id }]));

export function saveValuation(propertyId: string, input: unknown, id?: string): Promise<Result<PropertyValuation>> {
  const parsed = valuationInput.safeParse(input);
  if (!parsed.success) return Promise.resolve(failIssue(parsed.error));
  const state = current().state;
  if (!state.properties.some((p) => p.id === propertyId)) return Promise.resolve(fail("El inmueble ya no existe"));
  // Una valoración por fecha: guardar otra el mismo día la sustituye.
  const same = state.valuations.find((v) => v.propertyId === propertyId && v.date === parsed.data.date);
  const row: PropertyValuation = { ...parsed.data, id: id ?? same?.id ?? newId(), propertyId };
  return attempt(async () => {
    await commit([{ op: "putValuation", row }]);
    return row;
  });
}
export const removeValuation = (id: string): Promise<Result> => attempt(() => commit([{ op: "delValuation", id }]));
