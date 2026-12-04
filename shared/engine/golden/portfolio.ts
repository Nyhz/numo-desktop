// Cartera de referencia: una cartera inventada, pequeña y fija, que recorre de
// 2021 a 2025 todos los casos que el motor de cálculo tiene que resolver bien.
// `golden.test.ts` calcula sus informes y los compara con los JSON guardados en
// esta carpeta: si una cifra de un año pasado cambia, el test falla.
//
// Reglas de este archivo:
//  · Nada depende del reloj ni del azar: ids, fechas y precios son literales.
//  · No se retocan operaciones ya escritas para «arreglar» un test: cambiar la
//    cartera cambia todas las cifras guardadas. Lo nuevo se añade al final de
//    su historia, con fecha posterior, y se explica en el commit.
//  · Cada operación es algo que la app podría guardar: pasa `txInput` y las
//    reglas de `checkTx` (lo comprueba el propio test).

import { EMPTY_STATE } from "../../../src/data/backend.ts";
import { dayNum, isoOf } from "../../dates.ts";
import type { Account, AppState, Asset, Point, Tx } from "../../types.ts";

/** «Hoy» del test. Los precios llegan hasta febrero de 2026. */
export const GOLDEN_TODAY = "2026-03-15";
/** Ejercicios que se comparan con su informe guardado. */
export const GOLDEN_YEARS = [2021, 2022, 2023, 2024, 2025];

// ── Cuentas ────────────────────────────────────────────────────────────────
// Los nombres empiezan por letras distintas a propósito: los informes ordenan
// por nombre y así el orden no depende del idioma del equipo.

const BROKER = "acc-broker";
const BROKER2 = "acc-broker2";
const EMERGENCY = "acc-emergency";
const EXCHANGE = "acc-exchange";

const account = (over: Partial<Account> & Pick<Account, "id" | "name" | "kind">): Account => ({
  institution: "",
  currency: "EUR",
  color: 0,
  trackCash: over.kind === "emergency",
  country: "ES",
  archived: false,
  createdAt: "2021-01-01T09:00:00.000Z",
  ...over,
});

const accounts: Account[] = [
  account({ id: BROKER, name: "Bróker Norte", kind: "broker", institution: "Norte Valores", color: 1 }),
  // El segundo bróker es extranjero: ahí acaba parte del ETF tras cambiar de entidad.
  account({ id: BROKER2, name: "Bróker Sur", kind: "broker", institution: "Sur Bank", country: "DE", color: 2 }),
  // El único efectivo que se lleva: ingresos, retiradas e intereses.
  account({ id: EMERGENCY, name: "Colchón", kind: "emergency", institution: "Banco Ahorro", color: 3 }),
  account({ id: EXCHANGE, name: "Exchange", kind: "crypto", institution: "Cripto Exchange", country: "IE", color: 4 }),
];

// ── Activos ────────────────────────────────────────────────────────────────

const WORLD = "as-world";
const TECH = "as-tech";
const BANK = "as-bank";
const FUND_BONDS = "as-fund-bonds";
const FUND_GLOBAL = "as-fund-global";
const ETHER = "as-ether";

const asset = (over: Partial<Asset> & Pick<Asset, "id" | "name" | "kind" | "priceSource">): Asset => ({
  symbol: null,
  isin: null,
  currency: "EUR",
  goalId: null,
  planExcluded: false,
  taxCountry: null,
  createdAt: "2021-01-01T09:00:00.000Z",
  ...over,
});

// Los ISIN son inventados (solo cuenta su prefijo de país).
const assets: Asset[] = [
  asset({ id: WORLD, name: "ETF Mundo", kind: "etf", isin: "IE00GOLDEN01", priceSource: "xetra" }),
  asset({ id: TECH, name: "Tecnológica Inc.", kind: "stock", symbol: "TECH", isin: "US00GOLDEN02", currency: "USD", priceSource: "nasdaq" }),
  asset({ id: BANK, name: "Banco Ibérico", kind: "stock", isin: "ES00GOLDEN03", priceSource: "bme" }),
  asset({ id: FUND_BONDS, name: "Fondo Renta Fija", kind: "fund", isin: "ES00GOLDEN04", priceSource: "ft" }),
  asset({ id: FUND_GLOBAL, name: "Fondo Global", kind: "fund", isin: "LU00GOLDEN05", priceSource: "ft" }),
  asset({ id: ETHER, name: "Ether", kind: "crypto", symbol: "ETHEUR", priceSource: "binance" }),
];

// ── Operaciones ────────────────────────────────────────────────────────────

type TxOver = Partial<Tx> & Pick<Tx, "id" | "date" | "type" | "accountId">;
const tx = (over: TxOver): Tx => ({
  assetId: null,
  quantity: null,
  price: null,
  amount: null,
  currency: "EUR",
  fxRate: 1,
  fee: 0,
  // La comisión va en la divisa de la operación salvo que se diga otra cosa.
  feeCurrency: over.currency ?? "EUR",
  taxSource: 0,
  taxHome: 0,
  toAccountId: null,
  toAssetId: null,
  toQuantity: null,
  note: "",
  createdAt: `${over.date}T10:00:00.000Z`,
  ...over,
});

/** Operación en dólares: `fxRate` son dólares por euro el día de la operación. */
const usd = (fxRate: number, over: TxOver): Tx => tx({ currency: "USD", fxRate, ...over });

// ETF Mundo (EUR): tres compras, cambio parcial de bróker y ventas en 2021, 2024 y 2025.
//   Lotes: L1 20 uds. por 1.602,00 · L2 15 uds. por 1.322,00 · L3 10 uds. por 922,00 · L4 8 uds. por 945,00
const worldEtf: Tx[] = [
  tx({ id: "world-buy-1", date: "2021-01-11", type: "buy", accountId: BROKER, assetId: WORLD, quantity: 20, price: 80, fee: 2 }),
  tx({ id: "world-buy-2", date: "2021-05-10", type: "buy", accountId: BROKER, assetId: WORLD, quantity: 15, price: 88, fee: 2 }),
  // Primera venta: 10 uds. salen de L1 (FIFO). Ganancia 147,00.
  tx({ id: "world-sell-1", date: "2021-11-15", type: "sell", accountId: BROKER, assetId: WORLD, quantity: 10, price: 95, fee: 2 }),
  tx({ id: "world-buy-3", date: "2022-02-14", type: "buy", accountId: BROKER, assetId: WORLD, quantity: 10, price: 92, fee: 2 }),
  // Cambio de bróker: 25 de las 35 uds. pasan a Bróker Sur. No es una venta; cobran 12 € por moverlas.
  tx({ id: "world-move", date: "2023-05-15", type: "transfer", accountId: BROKER, assetId: WORLD, quantity: 25, toAccountId: BROKER2, fee: 12, note: "Cambio de bróker" }),
  // Segunda venta, desde el bróker nuevo: agota L1 (10 uds.) y toma 10 de L2.
  tx({ id: "world-sell-2", date: "2024-06-10", type: "sell", accountId: BROKER2, assetId: WORLD, quantity: 20, price: 110, fee: 3 }),
  tx({ id: "world-buy-4", date: "2025-03-03", type: "buy", accountId: BROKER2, assetId: WORLD, quantity: 8, price: 118, fee: 1 }),
  // Tercera venta: las 5 uds. que quedaban de L2, compradas a 88: gana aunque el precio haya caído desde marzo.
  tx({ id: "world-sell-3", date: "2025-04-07", type: "sell", accountId: BROKER2, assetId: WORLD, quantity: 5, price: 100, fee: 2 }),
];

// Tecnológica Inc. (USD): compra antes del split 4×1 de junio de 2022, otra después,
// dividendo anual con retención en origen (15 %) y en España (19 % del resto) y una venta en 2024.
//   Unidades: 10 × 4 + 10 − 30 = 20
const tech: Tx[] = [
  // 10 acciones a 240 $ = 2.400 $ a 1,20 = 2.000,00 €, más 2 € de comisión cobrada en euros.
  usd(1.2, { id: "tech-buy-1", date: "2021-03-08", type: "buy", accountId: BROKER, assetId: TECH, quantity: 10, price: 240, fee: 2, feeCurrency: "EUR" }),
  // 10 acciones × 2,40 $ = 24,00 $.
  usd(1.21, { id: "tech-div-2021", date: "2021-06-15", type: "dividend", accountId: BROKER, assetId: TECH, amount: 24, taxSource: 3.6, taxHome: 3.88 }),
  // Tras el split son 40 acciones × 0,60 $ = 24,00 $.
  usd(1.04, { id: "tech-div-2022", date: "2022-06-15", type: "dividend", accountId: BROKER, assetId: TECH, amount: 24, taxSource: 3.6, taxHome: 3.88 }),
  // Compra ya con acciones nuevas; la comisión se cobra en dólares.
  usd(1.01, { id: "tech-buy-2", date: "2022-09-12", type: "buy", accountId: BROKER, assetId: TECH, quantity: 10, price: 55, fee: 1 }),
  // 50 acciones × 0,60 $ = 30,00 $.
  usd(1.09, { id: "tech-div-2023", date: "2023-06-15", type: "dividend", accountId: BROKER, assetId: TECH, amount: 30, taxSource: 4.5, taxHome: 4.85 }),
  usd(1.07, { id: "tech-div-2024", date: "2024-06-14", type: "dividend", accountId: BROKER, assetId: TECH, amount: 30, taxSource: 4.5, taxHome: 4.85 }),
  // Venta de 30 acciones: salen del primer lote, que tras el split son 40.
  usd(1.11, { id: "tech-sell-1", date: "2024-09-16", type: "sell", accountId: BROKER, assetId: TECH, quantity: 30, price: 90, fee: 3 }),
  // 20 acciones × 0,60 $ = 12,00 $.
  usd(1.15, { id: "tech-div-2025", date: "2025-06-16", type: "dividend", accountId: BROKER, assetId: TECH, amount: 12, taxSource: 1.8, taxHome: 1.94 }),
];

// Banco Ibérico (EUR): venta con pérdidas y recompra a las cuatro semanas (2022),
// venta con ganancia al año siguiente y, en 2025, otra pérdida conservando acciones
// compradas un mes antes. Dividendos con la retención española del 19 %.
const bank: Tx[] = [
  tx({ id: "bank-buy-1", date: "2021-10-04", type: "buy", accountId: BROKER, assetId: BANK, quantity: 200, price: 3, fee: 3 }),
  tx({ id: "bank-div-2022", date: "2022-05-05", type: "dividend", accountId: BROKER, assetId: BANK, amount: 16, taxHome: 3.04 }),
  // Pérdida: 200 × 2,40 − 3 = 477,00 frente a 603,00 de coste → −126,00.
  tx({ id: "bank-sell-1", date: "2022-10-10", type: "sell", accountId: BROKER, assetId: BANK, quantity: 200, price: 2.4, fee: 3 }),
  // Recompra dentro de los dos meses siguientes: la pérdida anterior queda «a revisar».
  tx({ id: "bank-buy-2", date: "2022-11-07", type: "buy", accountId: BROKER, assetId: BANK, quantity: 250, price: 2.3, fee: 3 }),
  tx({ id: "bank-div-2023", date: "2023-04-20", type: "dividend", accountId: BROKER, assetId: BANK, amount: 25, taxHome: 4.75 }),
  // Ganancia: 250 × 3,40 − 3 = 847,00 frente a 578,00 → +269,00.
  tx({ id: "bank-sell-2", date: "2023-09-11", type: "sell", accountId: BROKER, assetId: BANK, quantity: 250, price: 3.4, fee: 3 }),
  tx({ id: "bank-buy-3", date: "2025-01-13", type: "buy", accountId: BROKER, assetId: BANK, quantity: 300, price: 4, fee: 3 }),
  tx({ id: "bank-buy-4", date: "2025-03-10", type: "buy", accountId: BROKER, assetId: BANK, quantity: 100, price: 3.9, fee: 3 }),
  // Pérdida vendiendo el lote de enero mientras sigue en cartera el de marzo (menos de dos meses): «a revisar».
  tx({ id: "bank-sell-3", date: "2025-04-07", type: "sell", accountId: BROKER, assetId: BANK, quantity: 300, price: 3.5, fee: 3 }),
  tx({ id: "bank-div-2025", date: "2025-05-08", type: "dividend", accountId: BROKER, assetId: BANK, amount: 15, taxHome: 2.85 }),
];

// Fondos (EUR): dos suscripciones al de renta fija, traspaso sin tributar de 120
// participaciones al fondo global (que ya tenía una compra propia) y reembolso en 2024.
// El destino hereda fecha y coste de cada lote traspasado:
//   100 part. de 2021 (1.000,00 €) → 40 part. · 20 part. de 2022 (192,00 €) → 8 part.
const funds: Tx[] = [
  tx({ id: "bonds-buy-1", date: "2021-02-15", type: "buy", accountId: BROKER, assetId: FUND_BONDS, quantity: 100, price: 10 }),
  tx({ id: "bonds-buy-2", date: "2022-03-10", type: "buy", accountId: BROKER, assetId: FUND_BONDS, quantity: 50, price: 9.6 }),
  tx({ id: "global-buy-1", date: "2023-01-16", type: "buy", accountId: BROKER, assetId: FUND_GLOBAL, quantity: 10, price: 21.5 }),
  // 120 part. a 9,20 = 1.104,00 € → 48 part. del fondo global a 23,00.
  tx({ id: "funds-transfer", date: "2023-06-20", type: "transfer", accountId: BROKER, assetId: FUND_BONDS, quantity: 120, toAssetId: FUND_GLOBAL, toQuantity: 48, note: "Traspaso entre fondos" }),
  // Reembolso de 45 part.: las 40 heredadas de 2021 y 5 de las 8 heredadas de 2022.
  tx({ id: "global-sell-1", date: "2024-10-15", type: "sell", accountId: BROKER, assetId: FUND_GLOBAL, quantity: 45, price: 28.8 }),
];

// Ether (EUR): compra, venta parcial con pérdidas en 2022 (recompra al mes: en cripto
// no hay ventana de recompra, así que no se marca) y venta parcial con ganancia en 2025.
const ether: Tx[] = [
  tx({ id: "ether-buy-1", date: "2021-09-06", type: "buy", accountId: EXCHANGE, assetId: ETHER, quantity: 0.75, price: 2800, fee: 5 }),
  tx({ id: "ether-sell-1", date: "2022-06-20", type: "sell", accountId: EXCHANGE, assetId: ETHER, quantity: 0.25, price: 1000, fee: 1 }),
  tx({ id: "ether-buy-2", date: "2022-07-18", type: "buy", accountId: EXCHANGE, assetId: ETHER, quantity: 0.125, price: 1100, fee: 1 }),
  tx({ id: "ether-sell-2", date: "2025-08-11", type: "sell", accountId: EXCHANGE, assetId: ETHER, quantity: 0.5, price: 3800, fee: 4 }),
];

// Colchón: el fondo de emergencia. Intereses brutos con su retención del 19 %.
//   Saldo a 31-12-2025: 6.000 + 1.500 − 800 + 1.000 − 500 + intereses netos (19,44 + 36,45 + 97,20 + 121,50 + 81,00) = 7.555,59
const emergency: Tx[] = [
  tx({ id: "cash-in-1", date: "2021-01-04", type: "deposit", accountId: EMERGENCY, amount: 6000 }),
  tx({ id: "cash-int-2021", date: "2021-12-31", type: "interest", accountId: EMERGENCY, amount: 24, taxHome: 4.56 }),
  tx({ id: "cash-in-2", date: "2022-01-03", type: "deposit", accountId: EMERGENCY, amount: 1500 }),
  tx({ id: "cash-out-1", date: "2022-07-11", type: "withdrawal", accountId: EMERGENCY, amount: 800, note: "Avería del coche" }),
  tx({ id: "cash-int-2022", date: "2022-12-30", type: "interest", accountId: EMERGENCY, amount: 45, taxHome: 8.55 }),
  tx({ id: "cash-int-2023", date: "2023-12-29", type: "interest", accountId: EMERGENCY, amount: 120, taxHome: 22.8 }),
  tx({ id: "cash-in-3", date: "2024-03-04", type: "deposit", accountId: EMERGENCY, amount: 1000 }),
  tx({ id: "cash-int-2024", date: "2024-12-31", type: "interest", accountId: EMERGENCY, amount: 150, taxHome: 28.5 }),
  // Retirada en pleno cuarto trimestre: el saldo medio del trimestre no coincide con el final.
  tx({ id: "cash-out-2", date: "2025-11-03", type: "withdrawal", accountId: EMERGENCY, amount: 500 }),
  tx({ id: "cash-int-2025", date: "2025-12-31", type: "interest", accountId: EMERGENCY, amount: 100, taxHome: 19 }),
];

// Comisión suelta. La app ya no deja crearlas (las comisiones van dentro de cada
// compra o venta), pero las antiguas siguen guardadas y el motor las tiene que sumar.
const looseFees: Tx[] = [
  tx({ id: "broker-fee-2021", date: "2021-12-20", type: "fee", accountId: BROKER, amount: 6, note: "Custodia anual" }),
];

const txs: Tx[] = [...worldEtf, ...tech, ...bank, ...funds, ...ether, ...emergency, ...looseFees];

// ── Precios y cambio ───────────────────────────────────────────────────────
// Un cierre por mes, el último día, de enero de 2021 a febrero de 2026: una fila
// por año. Son inventados, pero siguen de cerca los precios de las operaciones.
// Van escritos tal cual, sin fórmulas, para que ninguna cifra dependa de un redondeo.

const monthEnd = (i: number): string => {
  const next = i + 1; // primer día del mes siguiente, menos un día
  return isoOf(dayNum(`${2021 + Math.floor(next / 12)}-${String((next % 12) + 1).padStart(2, "0")}-01`) - 1);
};
const monthly = (rows: number[][]): Point[] => rows.flat().map((value, i): Point => [monthEnd(i), value]);

const prices: Record<string, Point[]> = {
  [WORLD]: monthly([
    [81, 82.5, 86, 87.5, 88.5, 90.5, 91, 93, 91, 94, 95.5, 97],
    [93, 91.5, 94, 91, 89.5, 84, 90, 87.5, 82, 85, 86.5, 83],
    [86.5, 87, 87.5, 88, 90, 92.5, 94.5, 93.5, 91.5, 89, 94, 97.5],
    [100, 103.5, 107, 105, 108, 111.5, 112, 112.5, 114, 115, 121, 120],
    [123, 121, 112, 108, 114, 115, 119.5, 120, 123.5, 127, 127.5, 128.5],
    [130, 131],
  ]),
  // En dólares y en acciones de hoy: los cierres anteriores al split ya están divididos entre 4.
  [TECH]: monthly([
    [58, 60.5, 61, 65, 62.5, 66, 70, 73, 68, 76, 78, 80],
    [72, 70, 71.5, 62, 60, 56, 61, 57, 52, 54, 53, 48],
    [52, 51, 56, 58, 63, 66, 68, 67, 64, 63, 68, 71],
    [73, 76, 78, 75, 80, 85, 84, 88, 91, 89, 94, 96],
    [99, 93, 85, 86, 92, 97, 101, 103, 106, 110, 108, 109],
    [112, 114],
  ]),
  [BANK]: monthly([
    [2.55, 2.9, 2.95, 3.1, 3.3, 3.2, 3.05, 3.1, 3.15, 3.05, 2.85, 2.95],
    [3.1, 2.95, 3, 2.8, 2.95, 2.7, 2.5, 2.45, 2.45, 2.35, 2.4, 2.55],
    [2.8, 3, 2.85, 2.95, 3, 3.1, 3.25, 3.3, 3.45, 3.4, 3.55, 3.6],
    [3.65, 3.7, 3.9, 4.1, 4.2, 4.05, 4.1, 4.15, 4.2, 4.15, 4, 3.95],
    [4.05, 4.15, 3.85, 3.6, 3.95, 4.1, 4.3, 4.4, 4.45, 4.55, 4.6, 4.7],
    [4.75, 4.8],
  ]),
  [FUND_BONDS]: monthly([
    [10.02, 9.98, 9.99, 10.01, 10.03, 10.06, 10.12, 10.1, 10.02, 9.98, 10.01, 9.97],
    [9.85, 9.72, 9.55, 9.3, 9.22, 9.05, 9.28, 9.02, 8.75, 8.74, 8.92, 8.78],
    [8.95, 8.82, 8.98, 9.02, 9.05, 9.18, 9.21, 9.2, 9.05, 9.08, 9.32, 9.58],
    [9.55, 9.48, 9.56, 9.42, 9.47, 9.54, 9.72, 9.8, 9.9, 9.76, 9.92, 9.8],
    [9.84, 9.9, 9.82, 9.96, 9.94, 10.03, 10.02, 10.04, 10.08, 10.14, 10.15, 10.12],
    [10.16, 10.18],
  ]),
  [FUND_GLOBAL]: monthly([
    [20.1, 20.55, 21.6, 21.95, 22.05, 22.8, 23, 23.6, 23, 23.95, 24.3, 24.9],
    [23.8, 23.3, 24, 23.2, 22.8, 21.3, 22.9, 22.3, 20.8, 21.6, 22, 21.1],
    [21.9, 22, 22.2, 22.3, 22.6, 23.2, 23.7, 23.5, 23, 22.4, 23.6, 24.5],
    [25.1, 26, 26.9, 26.4, 27.1, 28, 28.1, 28.3, 28.6, 28.9, 30.4, 30.1],
    [30.9, 30.4, 28.1, 27.1, 28.6, 28.9, 30, 30.1, 31, 31.9, 32, 32.2],
    [32.6, 32.9],
  ]),
  [ETHER]: monthly([
    [1080, 1180, 1630, 2300, 2200, 1900, 2130, 2900, 2590, 3700, 4080, 3240],
    [2400, 2600, 2960, 2600, 1800, 1020, 1640, 1550, 1360, 1590, 1250, 1120],
    [1460, 1520, 1680, 1700, 1750, 1770, 1690, 1520, 1580, 1710, 1880, 2060],
    [2110, 3090, 3380, 2820, 3470, 3200, 2990, 2270, 2330, 2310, 3500, 3220],
    [3180, 2150, 1690, 1580, 2230, 2110, 3240, 3750, 3530, 3340, 2600, 2540],
    [2500, 2450],
  ]),
};

/** Dólares por euro (convención del BCE), a fin de mes. */
const fx: Record<string, Point[]> = {
  USD: monthly([
    [1.2136, 1.2121, 1.1725, 1.2082, 1.2201, 1.1884, 1.1891, 1.1834, 1.1579, 1.1645, 1.1363, 1.1326],
    [1.1156, 1.1199, 1.1101, 1.054, 1.0713, 1.0387, 1.0198, 1, 0.9748, 0.9914, 1.0376, 1.0666],
    [1.0833, 1.0619, 1.0875, 1.0981, 1.0683, 1.0866, 1.1023, 1.0868, 1.0594, 1.0619, 1.0931, 1.105],
    [1.0837, 1.0826, 1.0811, 1.0718, 1.0852, 1.0705, 1.0832, 1.1087, 1.1196, 1.0882, 1.0562, 1.0389],
    [1.0393, 1.0411, 1.0815, 1.1373, 1.1339, 1.172, 1.1446, 1.1658, 1.1741, 1.1554, 1.1612, 1.1702],
    [1.1815, 1.1764],
  ]),
};

/** Split 4×1 de Tecnológica: cada acción antigua pasa a ser cuatro. */
const splits: Record<string, Point[]> = { [TECH]: [["2022-06-06", 4]] };

/**
 * La cartera de referencia. Parte de `EMPTY_STATE` para que un campo nuevo de
 * `AppState` no obligue a tocar este archivo. Sin inmuebles ni plan: los informes
 * fiscales no los usan.
 */
export const GOLDEN_STATE: AppState = { ...EMPTY_STATE, accounts, assets, txs, prices, fx, splits };
