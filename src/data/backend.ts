import type { Account, AppState, Asset, ForeignFiling, Goal, Mortgage, MortgageEvent, Point, Property, PropertyValuation, Tx } from "../../shared/types.ts";

/**
 * Un cambio sobre los datos guardados. La interfaz nunca escribe SQL: describe
 * cambios, el mismo reductor los aplica al estado en memoria y el backend nativo
 * los traduce a una única transacción de SQLite.
 */
export type Op =
  // Los cambios sobre registros del usuario pueden llevar `at`: el momento del cambio
  // cuando viene de otro equipo (sincronización). Sin él, cuenta el momento de guardarlo.
  | { op: "putAccount"; row: Account; at?: string }
  /** Borra la cuenta y todas sus operaciones. */
  | { op: "delAccount"; id: string; at?: string }
  | { op: "putAsset"; row: Asset; at?: string }
  | { op: "delAsset"; id: string; at?: string }
  | { op: "putTx"; row: Tx; at?: string }
  | { op: "delTx"; id: string; at?: string }
  /** Con `replace` se sustituye el histórico entero del activo. */
  | { op: "prices"; assetId: string; points: Point[]; replace?: boolean }
  | { op: "delPrice"; assetId: string; date: string }
  | { op: "splits"; assetId: string; points: Point[] }
  | { op: "fx"; currency: string; points: Point[] }
  | { op: "meta"; key: string; value: string }
  | { op: "putGoal"; row: Goal; at?: string }
  /** Los activos del bloque quedan sin asignar. */
  | { op: "delGoal"; id: string; at?: string }
  | { op: "putProperty"; row: Property; at?: string }
  /** Borra también su hipoteca, eventos y valoraciones. */
  | { op: "delProperty"; id: string; at?: string }
  | { op: "putMortgage"; row: Mortgage; at?: string }
  | { op: "delMortgage"; id: string; at?: string }
  | { op: "putMortgageEvent"; row: MortgageEvent; at?: string }
  | { op: "delMortgageEvent"; id: string; at?: string }
  | { op: "putValuation"; row: PropertyValuation; at?: string }
  | { op: "delValuation"; id: string; at?: string }
  | { op: "putFiling"; row: ForeignFiling; at?: string }
  | { op: "delFiling"; id: string; at?: string };

export type Meta = Record<string, string>;
export type Loaded = { state: AppState; meta: Meta };

/** Registros del usuario que se sincronizan entre equipos, en orden de dependencia. */
export const ENTITIES = ["accounts", "goals", "assets", "properties", "mortgages", "txs", "mortgageEvents", "valuations", "filings"] as const;
export type Entity = (typeof ENTITIES)[number];
export type Stamp = { entity: Entity; id: string; at: string; deleted: boolean };
export type AppInfo = { version: string; dbPath: string; smoke: boolean };
/** `modified`: segundos desde 1970. */
export type BackupFile = { path: string; name: string; modified: number; bytes: number };

export interface Backend {
  /** true dentro de la app de escritorio; false en la vista previa del navegador. */
  readonly native: boolean;
  load(): Promise<Loaded>;
  apply(ops: Op[]): Promise<void>;
  httpGet(url: string): Promise<string>;
  /** Devuelve dónde se guardó, o null si el usuario canceló. */
  saveFile(name: string, data: string | Uint8Array): Promise<string | null>;
  exportBackup(name: string): Promise<string | null>;
  info(): Promise<AppInfo>;
  /** Por qué no se pudo abrir la base de datos al arrancar, o null. */
  startupError(): Promise<string | null>;
  /** Abre en el navegador la página de la que se descargan las versiones. */
  openReleases(): Promise<void>;
  /** La versión más nueva publicada, o null si ya se tiene. */
  checkUpdate(): Promise<{ version: string; notes: string } | null>;
  /** Descarga e instala la versión nueva y reinicia la app; `onProgress` recibe el porcentaje descargado. */
  installUpdate(onProgress: (pct: number) => void): Promise<void>;
  // ── Sincronización entre equipos (solo en la app de escritorio) ──
  /** Cuándo cambió por última vez cada registro, y cuáles se han borrado. */
  stamps(): Promise<Stamp[]>;
  /** Pide al usuario la carpeta compartida; devuelve la que se usará (o null si cancela). */
  syncPick(): Promise<string | null>;
  /** `sealed`: estaba cifrado en la carpeta. `locked`: lo está y aquí no hay contraseña, o no es la misma (el texto no se puede leer). */
  syncRead(dir: string): Promise<Array<{ name: string; text: string; sealed?: boolean; locked?: boolean }>>;
  syncWrite(dir: string, name: string, text: string): Promise<void>;
  /** Copia de seguridad inmediata de la base de datos, con una etiqueta en el nombre. */
  backupNow(label: string): Promise<void>;
  // ── Restaurar una copia (solo en la app de escritorio) ──
  /** Las copias de la carpeta «copias», de la más reciente a la más antigua. */
  backups(): Promise<BackupFile[]>;
  /** Pide al usuario una copia que guardó él; null si cancela. */
  backupPick(): Promise<string | null>;
  /** Sustituye los datos por los de la copia (antes guarda una de lo que hay). */
  restoreBackup(path: string): Promise<void>;
}

const mergePoints = (cur: Point[] | undefined, add: Point[]): Point[] => {
  if (!cur?.length) return [...add].sort((a, b) => a[0].localeCompare(b[0]));
  const m = new Map(cur);
  for (const [d, v] of add) m.set(d, v);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
};

const upsert = <T extends { id: string }>(list: T[], row: T): T[] =>
  list.some((x) => x.id === row.id) ? list.map((x) => (x.id === row.id ? row : x)) : [...list, row];

const without = <T>(rec: Record<string, T>, key: string): Record<string, T> => {
  const { [key]: _drop, ...rest } = rec;
  return rest;
};

/** Aplica los cambios al estado en memoria. Puro: devuelve objetos nuevos. */
export function reduce(loaded: Loaded, ops: Op[]): Loaded {
  let { state, meta } = loaded;
  for (const o of ops) {
    switch (o.op) {
      case "putAccount":
        state = { ...state, accounts: upsert(state.accounts, o.row) };
        break;
      case "delAccount":
        state = {
          ...state,
          accounts: state.accounts.filter((a) => a.id !== o.id),
          txs: state.txs.filter((t) => t.accountId !== o.id && t.toAccountId !== o.id),
        };
        break;
      case "putAsset":
        state = { ...state, assets: upsert(state.assets, o.row) };
        break;
      case "delAsset":
        state = {
          ...state,
          assets: state.assets.filter((a) => a.id !== o.id),
          prices: without(state.prices, o.id),
          splits: without(state.splits, o.id),
        };
        break;
      case "putTx":
        state = { ...state, txs: upsert(state.txs, o.row) };
        break;
      case "delTx":
        state = { ...state, txs: state.txs.filter((t) => t.id !== o.id) };
        break;
      case "prices":
        state = {
          ...state,
          prices: {
            ...state.prices,
            [o.assetId]: mergePoints(o.replace ? [] : state.prices[o.assetId], o.points),
          },
        };
        break;
      case "delPrice":
        state = {
          ...state,
          prices: {
            ...state.prices,
            [o.assetId]: (state.prices[o.assetId] ?? []).filter(([d]) => d !== o.date),
          },
        };
        break;
      case "splits":
        state = { ...state, splits: { ...state.splits, [o.assetId]: o.points } };
        break;
      case "fx":
        state = { ...state, fx: { ...state.fx, [o.currency]: mergePoints(state.fx[o.currency], o.points) } };
        break;
      case "meta":
        meta = { ...meta, [o.key]: o.value };
        if (o.key === "lastSync") state = { ...state, lastSync: o.value };
        break;
      case "putGoal":
        state = { ...state, goals: upsert(state.goals, o.row) };
        break;
      case "delGoal":
        state = {
          ...state,
          goals: state.goals.filter((g) => g.id !== o.id),
          assets: state.assets.map((a) => (a.goalId === o.id ? { ...a, goalId: null } : a)),
        };
        break;
      case "putProperty":
        state = { ...state, properties: upsert(state.properties, o.row) };
        break;
      case "delProperty": {
        const gone = new Set(state.mortgages.filter((m) => m.propertyId === o.id).map((m) => m.id));
        state = {
          ...state,
          properties: state.properties.filter((p) => p.id !== o.id),
          mortgages: state.mortgages.filter((m) => m.propertyId !== o.id),
          mortgageEvents: state.mortgageEvents.filter((e) => !gone.has(e.mortgageId)),
          valuations: state.valuations.filter((v) => v.propertyId !== o.id),
        };
        break;
      }
      case "putMortgage":
        state = { ...state, mortgages: upsert(state.mortgages, o.row) };
        break;
      case "delMortgage":
        state = {
          ...state,
          mortgages: state.mortgages.filter((m) => m.id !== o.id),
          mortgageEvents: state.mortgageEvents.filter((e) => e.mortgageId !== o.id),
        };
        break;
      case "putMortgageEvent":
        state = { ...state, mortgageEvents: upsert(state.mortgageEvents, o.row) };
        break;
      case "delMortgageEvent":
        state = { ...state, mortgageEvents: state.mortgageEvents.filter((e) => e.id !== o.id) };
        break;
      case "putValuation":
        state = { ...state, valuations: upsert(state.valuations, o.row) };
        break;
      case "delValuation":
        state = { ...state, valuations: state.valuations.filter((v) => v.id !== o.id) };
        break;
      case "putFiling":
        state = { ...state, filings: upsert(state.filings, o.row) };
        break;
      case "delFiling":
        state = { ...state, filings: state.filings.filter((f) => f.id !== o.id) };
        break;
    }
  }
  return { state, meta };
}

export const EMPTY_STATE: AppState = {
  accounts: [],
  assets: [],
  txs: [],
  prices: {},
  fx: {},
  splits: {},
  goals: [],
  properties: [],
  mortgages: [],
  mortgageEvents: [],
  valuations: [],
  filings: [],
  lastSync: null,
};
