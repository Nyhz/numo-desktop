import { afterEach, describe, expect, it, vi } from "vitest";
import type { Asset } from "../../shared/types.ts";
import { EMPTY_STATE, type Op } from "./backend.ts";
import {
  binanceCurrency,
  mergeSplits,
  parseBinanceKlines,
  parseEcbCsv,
  parseBmePrices,
  parseFundinfoChart,
  parseFundinfoCurrency,
  parseFundinfoTitle,
  parseNasdaqHistory,
  parseXetraHistory,
  parseFtHistory,
  parseFtQuote,
  parseIndexaAccounts,
  parseIndexaPortfolio,
  parseYahooChart,
  parseYahooSearch,
  pickIndexa,
  probeSource,
  rescaleBefore,
  splitSuspect,
  syncMarket,
  dueAssets,
} from "./market.ts";

describe("Financial Times", () => {
  const sheet = `<h1 class="mod-tearsheet-overview__header__name mod-tearsheet-overview__header__name--large">Fondo de Prueba A EUR</h1>
    <div data-mod-config="{&quot;xid&quot;:&quot;55667788&quot;}"></div>
    <li><span class="mod-ui-data-list__label">Price (EUR)</span><span class="mod-ui-data-list__value">1,234.5678</span></li>
    <div class="mod-disclaimer">Data delayed at least 15 minutes, as of Nov 20 2026.</div>`;

  it("lee el valor liquidativo, la divisa, la fecha y el identificador", () => {
    expect(parseFtQuote(sheet)).toEqual({ price: 1234.5678, currency: "EUR", date: "2026-11-20", xid: "55667788", name: "Fondo de Prueba A EUR" });
  });
  it("falla si la ficha no trae precio", () => {
    expect(() => parseFtQuote("<html>Sin datos</html>")).toThrow();
  });
  it("lee el histórico y se queda con el cierre", () => {
    const body = JSON.stringify({
      html: `<tr><td><span>Friday, November 20, 2026</span></td><td>10.10</td><td>10.30</td><td>10.00</td><td>10.25</td><td>0</td></tr>
             <tr><td><span>Thursday, November 19, 2026</span></td><td>1,010.10</td><td>1,010.30</td><td>1,010.00</td><td>1,010.20</td></tr>
             <tr><td>cabecera sin cifras</td></tr>`,
    });
    expect(parseFtHistory(body)).toEqual([
      ["2026-11-19", 1010.2],
      ["2026-11-20", 10.25],
    ]);
  });
});

describe("Yahoo Finance", () => {
  it("convierte peniques a libras, usa la fecha local de la bolsa y salta los huecos", () => {
    const json = JSON.stringify({
      chart: {
        error: null,
        result: [
          {
            meta: { currency: "GBp", symbol: "SHEL.L", instrumentType: "EQUITY", longName: "Shell plc", fullExchangeName: "LSE", gmtoffset: 3600 },
            // 23:30 UTC del día 1 = 00:30 del día 2 en la bolsa.
            timestamp: [1717284600, 1717371000, 1717457400],
            events: { splits: { "1": { date: 1717371000, numerator: 2, denominator: 1 } } },
            indicators: { quote: [{ close: [2500, null, 2600] }] },
          },
        ],
      },
    });
    const q = parseYahooChart(json);
    expect(q).toMatchObject({ currency: "GBP", kind: "stock", name: "Shell plc" });
    expect(q.points).toEqual([
      ["2024-06-02", 25],
      ["2024-06-04", 26],
    ]);
    expect(q.splits).toEqual([["2024-06-03", 2]]);
  });
  it("usa el precio de la última sesión cuando su vela aún no tiene cierre", () => {
    const json = JSON.stringify({
      chart: {
        error: null,
        result: [
          {
            meta: { currency: "USD", symbol: "GOOG", instrumentType: "EQUITY", gmtoffset: -18000, regularMarketPrice: 279.53, regularMarketTime: 1795467600 },
            timestamp: [1795185000, 1795444200],
            indicators: { quote: [{ close: [264, null] }] },
          },
        ],
      },
    });
    expect(parseYahooChart(json).points).toEqual([
      ["2026-11-20", 264],
      ["2026-11-23", 279.53],
    ]);
  });
  it("no añade ese precio si la vela del día ya trae cierre", () => {
    const json = JSON.stringify({
      chart: { error: null, result: [{ meta: { currency: "USD", symbol: "X", gmtoffset: 0, regularMarketPrice: 11, regularMarketTime: 1795467600 }, timestamp: [1795444200], indicators: { quote: [{ close: [10] }] } }] },
    });
    expect(parseYahooChart(json).points).toEqual([["2026-11-23", 10]]);
  });
  it("da un error legible si el símbolo no existe", () => {
    expect(() => parseYahooChart(JSON.stringify({ chart: { result: null, error: { description: "No data found" } } }))).toThrow("No data found");
  });
  it("filtra los resultados de búsqueda a tipos conocidos", () => {
    const hits = parseYahooSearch(JSON.stringify({ quotes: [{ symbol: "VWCE.DE", longname: "Vanguard FTSE All-World", quoteType: "ETF", exchDisp: "XETRA" }, { symbol: "X", quoteType: "OPTION" }] }));
    expect(hits).toEqual([{ symbol: "VWCE.DE", name: "Vanguard FTSE All-World", kind: "etf", exchange: "XETRA" }]);
  });
});

describe("BCE y splits", () => {
  it("lee el CSV del BCE por nombre de columna", () => {
    const csv = "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,TITLE\nA,D,USD,EUR,SP00,A,2024-01-02,1.0956,\"US dollar, daily\"\nA,D,USD,EUR,SP00,A,2024-01-03,,x\nA,D,GBP,EUR,SP00,A,2024-01-02,0.86645,x";
    const out = parseEcbCsv(csv);
    expect(out.get("USD")).toEqual([["2024-01-02", 1.0956]]);
    expect(out.get("GBP")).toEqual([["2024-01-02", 0.86645]]);
  });
  it("no aplica dos veces un split que Yahoo fecha unos días distinto", () => {
    expect(mergeSplits([["2026-07-20", 0.04]], [["2026-07-22", 0.04], ["2024-06-10", 10]])).toEqual([
      ["2024-06-10", 10],
      ["2026-07-20", 0.04],
    ]);
  });
});

describe("actualización", () => {
  const asset = (id: string, patch: Partial<Asset>): Asset => ({
    id,
    name: id,
    kind: "etf",
    symbol: null,
    isin: null,
    currency: "EUR",
    priceSource: "yahoo",
    goalId: null,
    planExcluded: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...patch,
  });
  const metaOps = (ops: Op[]) => Object.fromEntries(ops.flatMap((o) => (o.op === "meta" ? [[o.key, o.value]] : [])));
  const chart = (symbol: string) =>
    JSON.stringify({
      chart: { error: null, result: [{ meta: { currency: "EUR", symbol, gmtoffset: 0 }, timestamp: [Date.UTC(2026, 10, 20) / 1000], indicators: { quote: [{ close: [50] }] } }] },
    });

  it("anota qué activos se quedan sin actualizar cuando Yahoo bloquea, y deja de insistir", async () => {
    const state = { ...EMPTY_STATE, assets: [asset("a", { symbol: "AAA" }), asset("b", { symbol: "BBB" }), asset("c", { symbol: "CCC" })] };
    const asked: string[] = [];
    const get = async (url: string) => {
      asked.push(url);
      if (url.includes("AAA")) return chart("AAA");
      throw new Error("HTTP 429");
    };
    const { ops, issues } = await syncMarket(state, {}, get, true);
    const meta = metaOps(ops);
    expect(meta["fetched:asset:a"]).toBeTruthy();
    expect(JSON.parse(meta["failed:asset:b"]!).message).toMatch(/limitando/);
    expect(JSON.parse(meta["failed:asset:c"]!).message).toMatch(/limitando/);
    expect(asked.filter((u) => u.includes("CCC"))).toHaveLength(0);
    expect(issues).toHaveLength(1);
    expect(meta.lastSync).toBeTruthy();
  });

  it("no cuenta como actualización una ronda en la que todo falla, y limpia el fallo al recuperarse", async () => {
    const state = { ...EMPTY_STATE, assets: [asset("a", { symbol: "AAA" })] };
    const down = await syncMarket(state, {}, async () => Promise.reject(new Error("sin conexión")), true);
    const meta = metaOps(down.ops);
    expect(JSON.parse(meta["failed:asset:a"]!).message).toBe("sin conexión");
    expect(meta.lastSync).toBeUndefined();
    const up = await syncMarket(state, meta, async () => chart("AAA"), true);
    expect(metaOps(up.ops)["failed:asset:a"]).toBe("");
  });

  it("comprueba una fuente antes de guardar el activo", async () => {
    const probe = await probeSource(async () => chart("AAA"), { priceSource: "yahoo", symbol: "AAA", isin: null, currency: "USD" });
    expect(probe).toMatchObject({ price: 50, date: "2026-11-20", currency: "EUR" });
    await expect(probeSource(async () => "<html></html>", { priceSource: "ft", symbol: null, isin: "ES0000000000", currency: "EUR" })).rejects.toThrow();
  });
});

describe("bolsas y fundinfo", () => {
  const xetra = JSON.stringify({ s: "ok", c: [159.34, 165.04, 162.7], t: [1795136400, 1795395600, 1795482000] });
  const bmeLast = JSON.stringify({
    hasMoreResults: false,
    data: [
      { date: "20261124", close: 0, last: 0.885 },
      { date: "20261123", close: 0.899, last: 0.899 },
    ],
  });
  const nasdaq = JSON.stringify({
    data: {
      symbol: "GOOG",
      tradesTable: {
        rows: [
          { date: "11/23/2026", close: "$279.53" },
          { date: "11/20/2026", close: "$1,264.00" },
        ],
      },
    },
  });
  // fundinfo como responde de verdad: el gráfico de la ficha (vacío si no tiene el ISIN),
  // la ficha en JSON y la página, de la que sale el nombre.
  const fundinfo = (url: string) =>
    url.includes("/Charts/")
      ? url.includes("ES0146309002") ? JSON.stringify([[Date.UTC(2026, 10, 20), 208.1853]]) : ""
      : url.includes("/Fund/Data")
        ? JSON.stringify({ Data: { S: { OFST020000: "ES0146309002", OFST010410: "EUR" } }, Message: "Information is only published by fund groups who are active members" })
        : "<title>FONDO DE PRUEBA &amp; CIA | fundinfo</title>";

  it("lee las barras diarias de Deutsche Börse con su fecha", () => {
    expect(parseXetraHistory(xetra)).toEqual([
      ["2026-11-20", 159.34],
      ["2026-11-23", 165.04],
      ["2026-11-24", 162.7],
    ]);
    expect(parseXetraHistory('{"s":"no_data"}')).toEqual([]);
  });

  it("en BME usa el último cruce mientras la sesión de hoy no tiene cierre", () => {
    expect(parseBmePrices(bmeLast).points).toEqual([
      ["2026-11-23", 0.899],
      ["2026-11-24", 0.885],
    ]);
  });

  it("lee las fechas y los importes con formato estadounidense de Nasdaq", () => {
    expect(parseNasdaqHistory(nasdaq)).toEqual([
      ["2026-11-20", 1264],
      ["2026-11-23", 279.53],
    ]);
    expect(parseNasdaqHistory('{"data":null}')).toEqual([]);
  });

  it("de fundinfo saca los valores liquidativos del gráfico, la divisa de la ficha y el nombre del título", () => {
    expect(parseFundinfoChart("[[1795132800000,208.1853000],[1795046400000,207.5],[1795219200000,0]]")).toEqual([
      ["2026-11-19", 207.5],
      ["2026-11-20", 208.1853],
    ]);
    expect(parseFundinfoChart("")).toEqual([]);
    expect(parseFundinfoCurrency(JSON.stringify({ Data: { S: { OFST020540: "eur", OFST010410: "USD" } } }))).toBe("EUR");
    expect(parseFundinfoCurrency(JSON.stringify({ Data: { S: { OFST010410: "USD" } } }))).toBe("USD");
    expect(parseFundinfoCurrency(JSON.stringify({ Data: null }))).toBeNull();
    expect(parseFundinfoTitle("<title>GROUPAMA TRESORERIE - IC | fundinfo</title>")).toBe("GROUPAMA TRESORERIE - IC");
    expect(parseFundinfoTitle("<title>Object moved</title>")).toBeNull();
  });

  it("en la ficha de FT toma la fecha del valor y no la de la página", () => {
    const sheet = `<span>as of Nov 24 2026</span><span class="mod-ui-data-list__label">Price (EUR)</span><span class="mod-ui-data-list__value">290.53</span><div>Data delayed, as of Nov 20 2026.</div>`;
    expect(parseFtQuote(sheet).date).toBe("2026-11-20");
  });

  const asset = (id: string, patch: Partial<Asset>): Asset => ({ id, name: id, kind: "etf", symbol: null, isin: null, currency: "EUR", priceSource: "xetra", goalId: null, planExcluded: false, createdAt: "2026-01-01T00:00:00.000Z", ...patch });
  const yahoo = (symbol: string, close: number, splits?: object) =>
    JSON.stringify({ chart: { error: null, result: [{ meta: { currency: "EUR", symbol, gmtoffset: 0 }, timestamp: [Date.UTC(2026, 10, 23) / 1000], events: splits ? { splits } : undefined, indicators: { quote: [{ close: [close] }] } }] } });

  it("solo se piden precios de lo que se tiene; lo archivado, una vez y solo si le falta su historia", () => {
    const tx = (assetId: string) => ({ id: `t-${assetId}`, date: "2025-01-10", type: "buy" as const, accountId: "c", assetId, quantity: 1, price: 10, amount: null, currency: "EUR", fxRate: 1, fee: 0, feeCurrency: "EUR", taxSource: 0, taxHome: 0, toAccountId: null, toAssetId: null, toQuantity: null, note: "", createdAt: "" });
    const state = {
      ...EMPTY_STATE,
      assets: [asset("tengo", { isin: "IE00B4L5Y983" }), asset("vendido", { isin: "IE00B5L8K969" }), asset("vendidoSinPrecios", { isin: "IE00BF4RFH31" }), asset("nuncaComprado", { isin: "IE00B4ND3602" })],
      txs: [tx("tengo"), tx("vendido"), tx("vendidoSinPrecios")],
      prices: { vendido: [["2025-01-10", 10]] as Array<[string, number]> },
    };
    const held = new Set(["tengo"]);
    expect(dueAssets(state, {}, false, held).map((a) => a.id)).toEqual(["tengo", "vendidoSinPrecios"]);
    // Ni forzando la actualización a mano se sigue lo que ya no se tiene.
    expect(dueAssets(state, {}, true, held).map((a) => a.id)).toEqual(["tengo", "vendidoSinPrecios"]);
    // Sin decir qué se tiene (pruebas), se piden todos.
    expect(dueAssets(state, {}).length).toBe(4);
  });

  it("pide cada activo a su bolsa y usa Yahoo de respaldo cuando la bolsa falla", async () => {
    const state = {
      ...EMPTY_STATE,
      assets: [
        asset("x", { isin: "IE00BK5BQT80", symbol: "VWCE.DE" }),
        asset("m", { priceSource: "bme", isin: "ES0126962069", symbol: "NXT.MC", kind: "stock" }),
        asset("u", { priceSource: "nasdaq", symbol: "GOOG", currency: "USD", kind: "stock" }),
        asset("f", { priceSource: "fundinfo", isin: "ES0146309002", kind: "fund" }),
        asset("z", { isin: "IE00SINRESPALDO" }),
      ],
      // Con histórico reciente no hace falta pedir más que lo último.
      prices: { m: [["2026-11-20", 0.868]] as Array<[string, number]>, f: [["2026-11-19", 212.2882]] as Array<[string, number]> },
    };
    const get = async (url: string) => {
      if (url.includes("deutsche-boerse")) throw new Error("HTTP 503");
      if (url.includes("bolsasymercados")) return bmeLast;
      if (url.includes("api.nasdaq.com")) return nasdaq;
      if (url.includes("fundinfo.com")) return fundinfo(url);
      if (url.includes("finance.yahoo.com")) return yahoo("VWCE.DE", 165.04);
      throw new Error("inesperado: " + url);
    };
    const { ops, issues } = await syncMarket(state, {}, get, true);
    const prices = Object.fromEntries(ops.flatMap((o) => (o.op === "prices" ? [[o.assetId, o.points]] : [])));
    expect(prices.x).toEqual([["2026-11-23", 165.04]]);
    expect(prices.m).toEqual([["2026-11-23", 0.899], ["2026-11-24", 0.885]]);
    expect(prices.u).toEqual([["2026-11-20", 1264], ["2026-11-23", 279.53]]);
    expect(prices.f).toEqual([["2026-11-20", 208.1853]]);
    const meta = Object.fromEntries(ops.flatMap((o) => (o.op === "meta" ? [[o.key, o.value]] : [])));
    expect(JSON.parse(meta["backup:asset:x"]!)).toMatchObject({ source: "Yahoo Finance", message: "Deutsche Börse: HTTP 503" });
    expect(meta["backup:asset:m"]).toBeUndefined();
    // Sin símbolo de respaldo, el fallo queda anotado en el activo.
    expect(JSON.parse(meta["failed:asset:z"]!).message).toBe("Deutsche Börse: HTTP 503");
    expect(meta["fetched:asset:z"]).toBeUndefined();
    // (El tipo de cambio del dólar también falla aquí: la prueba no simula el BCE.)
    expect(issues.map((i) => i.what).filter((w) => w !== "USD").sort()).toEqual(["x", "z"]);
  });

  it("detecta un split por el salto de precio, lo confirma y reescala lo anterior", async () => {
    const stored: Array<[string, number]> = [
      ["2026-11-19", 400],
      ["2026-11-20", 404],
    ];
    expect(splitSuspect(stored, [["2026-11-23", 101]])).toBe(true);
    expect(splitSuspect(stored, [["2026-11-23", 380]])).toBe(false);
    expect(rescaleBefore([...stored, ["2026-11-23", 101]], "2026-11-23", 4)).toEqual([
      ["2026-11-19", 100],
      ["2026-11-20", 101],
      ["2026-11-23", 101],
    ]);
    const state = { ...EMPTY_STATE, assets: [asset("u", { priceSource: "nasdaq", symbol: "GOOG", currency: "USD", kind: "stock" })], prices: { u: stored } };
    const get = async (url: string) =>
      url.includes("api.nasdaq.com")
        // Como hace Nasdaq de verdad: el histórico llega ya ajustado al split (el 20, 101 y no 404).
        ? JSON.stringify({ data: { tradesTable: { rows: [{ date: "11/23/2026", close: "$101.00" }, { date: "11/20/2026", close: "$101.00" }] } } })
        : yahoo("GOOG", 101, { a: { date: Date.UTC(2026, 10, 23) / 1000, numerator: 4, denominator: 1 } });
    const { ops } = await syncMarket(state, {}, get, true);
    expect(ops.find((o) => o.op === "splits")).toMatchObject({ assetId: "u", points: [["2026-11-23", 4]] });
    expect(ops.find((o) => o.op === "prices")).toMatchObject({ replace: true, points: [["2026-11-19", 100], ["2026-11-20", 101], ["2026-11-23", 101]] });
  });

  it("comprueba un fondo por ISIN antes de guardarlo", async () => {
    const probe = await probeSource(async (url) => fundinfo(url), { priceSource: "fundinfo", symbol: null, isin: "ES0146309002", currency: "EUR" });
    expect(probe).toMatchObject({ price: 208.1853, date: "2026-11-20", currency: "EUR", name: "FONDO DE PRUEBA & CIA", kind: "fund" });
    await expect(probeSource(async (url) => fundinfo(url), { priceSource: "fundinfo", symbol: null, isin: "ES0000000000", currency: "EUR" })).rejects.toThrow(/no tiene valor liquidativo/);
  });

  it("de un fondo nuevo baja el histórico de fundinfo desde antes de la primera compra, sin preguntar a FT", async () => {
    const fund = asset("f", { priceSource: "fundinfo", isin: "ES0146309002", kind: "fund" });
    const buy = { id: "t", date: "2026-11-05", type: "buy" as const, accountId: "c", assetId: "f", quantity: 1, price: 200, amount: null, currency: "EUR", fxRate: 1, fee: 0, feeCurrency: "EUR", taxSource: 0, taxHome: 0, toAccountId: null, toAssetId: null, toQuantity: null, note: "", createdAt: "" };
    const day = (m: number, d: number) => Date.UTC(2026, m - 1, d);
    const chart = JSON.stringify([[day(10, 1), 190], [day(10, 27), 199], [day(11, 5), 200], [day(11, 20), 208.1853]]);
    const asked: string[] = [];
    const { ops } = await syncMarket({ ...EMPTY_STATE, assets: [fund], txs: [buy] }, {}, async (url) => {
      asked.push(url);
      if (url.includes("/Charts/StockChartData?isin=ES0146309002&currency=EUR")) return chart;
      throw new Error("inesperado: " + url);
    }, true);
    // (Si el último valor ya es viejo se mira además la ficha de FT, pero su histórico no hace falta.)
    expect(asked.filter((u) => u.includes("fundinfo.com"))).toHaveLength(1);
    expect(asked.some((u) => u.includes("historical"))).toBe(false);
    // Como pasa con el resto de fuentes, se pide más de un año hacia atrás.
    expect(ops.find((o) => o.op === "prices")).toMatchObject({ points: [["2026-10-01", 190], ["2026-10-27", 199], ["2026-11-05", 200], ["2026-11-20", 208.1853]] });
  });

  describe("una fuente caída", () => {
    const sheet = `<span class="mod-ui-data-list__label">Price (EUR)</span><span class="mod-ui-data-list__value">210.50</span><div>Data delayed, as of Nov 20 2026.</div>`;
    const funds = [asset("f2", { priceSource: "fundinfo", isin: "ES0000000001", kind: "fund" }), asset("f1", { priceSource: "fundinfo", isin: "ES0146309002", kind: "fund" })];
    const stored = { f1: [["2026-11-19", 212.2882]] as Array<[string, number]>, f2: [["2026-11-19", 9.5]] as Array<[string, number]> };
    const run = async (fundinfoAnswer: (url: string) => string) => {
      const asked: string[] = [];
      const { ops } = await syncMarket({ ...EMPTY_STATE, assets: funds, prices: stored }, {}, async (url) => {
        asked.push(url.includes("fundinfo.com") ? "fundinfo" : "ft");
        return url.includes("fundinfo.com") ? fundinfoAnswer(url) : sheet;
      }, true);
      const meta = Object.fromEntries(ops.flatMap((o) => (o.op === "meta" ? [[o.key, o.value]] : [])));
      return { asked, meta };
    };

    it("no se le vuelve a preguntar en la misma actualización: el resto va directo al respaldo", async () => {
      const r = await run(() => {
        throw new Error("HTTP 400");
      });
      expect(r.asked).toEqual(["fundinfo", "ft", "ft"]);
      for (const id of ["f1", "f2"]) expect(JSON.parse(r.meta[`backup:asset:${id}`]!)).toMatchObject({ source: "Financial Times", message: "fundinfo: HTTP 400" });
    });

    it("un fallo de un solo activo no la da por caída", async () => {
      // f2 no está en fundinfo; f1 sí, y se le sigue preguntando.
      const r = await run(fundinfo);
      expect(r.asked.filter((x) => x === "fundinfo")).toHaveLength(2);
      expect(r.meta["failed:asset:f1"]).toBeUndefined();
    });
  });

  it("cada fuente va en su propia cola: una lenta no hace esperar a las demás", async () => {
    const state = {
      ...EMPTY_STATE,
      assets: [asset("x", { isin: "IE00BK5BQT80" }), asset("u", { priceSource: "nasdaq", symbol: "GOOG", currency: "USD", kind: "stock" })],
      prices: { x: [["2026-11-20", 160]] as Array<[string, number]>, u: [["2026-11-20", 1264]] as Array<[string, number]> },
    };
    let nasdaqAsked!: () => void;
    const waiting = new Promise<void>((resolve) => (nasdaqAsked = resolve));
    const progress: Array<{ done: number; total: number }> = [];
    const { ops } = await syncMarket(
      state,
      {},
      async (url) => {
        // Deutsche Börse no contesta hasta que se ha preguntado a Nasdaq: en serie, esto no acabaría.
        if (url.includes("deutsche-boerse")) return waiting.then(() => xetra);
        if (url.includes("api.nasdaq.com")) {
          nasdaqAsked();
          return nasdaq;
        }
        throw new Error("sin BCE en la prueba");
      },
      true,
      ({ done, total }) => progress.push({ done, total }),
    );
    expect(ops.filter((o) => o.op === "prices").map((o) => o.op === "prices" && o.assetId).sort()).toEqual(["u", "x"]);
    // El avance cuenta los terminados, no los empezados.
    expect(progress[0]).toEqual({ done: 0, total: 2 });
    expect(progress.at(-1)).toEqual({ done: 2, total: 2 });
  });

  describe("una fuente que responde con retraso", () => {
    afterEach(() => vi.useRealTimers());
    /** Fija el día de hoy (hora local) sin tocar los temporizadores. */
    const todayIs = (y: number, m: number, d: number, h = 12) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(y, m - 1, d, h) });

    const goog = asset("u", { priceSource: "nasdaq", symbol: "GOOG", currency: "USD", kind: "stock" });
    const stored: Array<[string, number]> = [["2026-11-24", 276.58], ["2026-11-25", 270.98]];
    const nasdaqUpTo = (...rows: Array<[string, string]>) => JSON.stringify({ data: { tradesTable: { rows: rows.map(([date, close]) => ({ date, close })) } } });
    // Lo que pasó de verdad: el histórico de Nasdaq se quedó en el miércoles 25 (el 26 fue Acción de Gracias).
    const stuck = nasdaqUpTo(["11/25/2026", "$270.98"], ["11/24/2026", "$276.58"]);
    const yahooDays = (currency: string, ...days: Array<[number, number]>) =>
      JSON.stringify({ chart: { error: null, result: [{ meta: { currency, symbol: "GOOG", gmtoffset: 0 }, timestamp: days.map(([d]) => Date.UTC(2026, 10, d) / 1000), indicators: { quote: [{ close: days.map(([, c]) => c) }] } }] } });
    const run = async (nasdaq: string, yahoo: string | Error) => {
      const asked: string[] = [];
      const get = async (url: string) => {
        asked.push(url.includes("api.nasdaq.com") ? "nasdaq" : url.includes("finance.yahoo.com") ? "yahoo" : "otro");
        if (url.includes("api.nasdaq.com")) return nasdaq;
        if (url.includes("finance.yahoo.com")) {
          if (yahoo instanceof Error) throw yahoo;
          return yahoo;
        }
        throw new Error("inesperado: " + url);
      };
      const { ops, issues } = await syncMarket({ ...EMPTY_STATE, assets: [goog], prices: { u: stored } }, {}, get, true);
      const meta = Object.fromEntries(ops.flatMap((o) => (o.op === "meta" ? [[o.key, o.value]] : [])));
      return { asked: asked.filter((a) => a !== "otro"), prices: ops.flatMap((o) => (o.op === "prices" ? [o.points] : [])), meta, issues: issues.filter((i) => i.what === "u") };
    };

    it("pide al respaldo lo posterior al último precio de la bolsa, y lo anota", async () => {
      todayIs(2026, 12, 1, 1);
      const r = await run(stuck, yahooDays("USD", [25, 999], [27, 272.44], [30, 291.78]));
      expect(r.asked).toEqual(["nasdaq", "yahoo"]);
      // Lo que la bolsa sí tiene es suyo: del respaldo solo entra lo que viene después.
      expect(r.prices).toEqual([[["2026-11-24", 276.58], ["2026-11-25", 270.98], ["2026-11-27", 272.44], ["2026-11-30", 291.78]]]);
      expect(JSON.parse(r.meta["backup:asset:u"]!)).toMatchObject({ source: "Yahoo Finance", message: "Nasdaq: va con retraso, su último precio es del 25/11" });
      expect(r.meta["fetched:asset:u"]).toBeTruthy();
      expect(r.meta["failed:asset:u"]).toBeUndefined();
      expect(r.issues).toHaveLength(1);
    });

    it("también cuando solo falta una sesión, que todavía no se marcaría como atrasado", async () => {
      // Lunes 30 por la noche: falta el viernes 27. El lunes aún no tiene cierre y no cuenta.
      todayIs(2026, 11, 30, 23);
      const r = await run(stuck, yahooDays("USD", [27, 272.44]));
      expect(r.prices[0]!.at(-1)).toEqual(["2026-11-27", 272.44]);
    });

    it("no molesta al respaldo si la bolsa va al día", async () => {
      todayIs(2026, 12, 1, 1);
      const r = await run(nasdaqUpTo(["11/30/2026", "$291.78"], ["11/27/2026", "$272.44"], ["11/25/2026", "$270.98"]), new Error("no debería pedirse"));
      expect(r.asked).toEqual(["nasdaq"]);
      expect(r.meta["backup:asset:u"]).toBeUndefined();
      // El festivo no cuenta: el viernes 27, con la bolsa en el miércoles 25, no falta nada.
      todayIs(2026, 11, 27, 10);
      expect((await run(stuck, new Error("no debería pedirse"))).asked).toEqual(["nasdaq"]);
    });

    it("si el respaldo falla, no tiene nada más nuevo o cotiza en otra divisa, se queda con lo de la bolsa y sin avisos", async () => {
      todayIs(2026, 12, 1, 1);
      for (const yahoo of [new Error("HTTP 500"), yahooDays("USD", [24, 276.58], [25, 270.98]), yahooDays("EUR", [27, 250], [30, 260])]) {
        const r = await run(stuck, yahoo);
        expect(r.asked).toEqual(["nasdaq", "yahoo"]);
        expect(r.prices).toEqual([[["2026-11-24", 276.58], ["2026-11-25", 270.98]]]);
        expect(r.meta["fetched:asset:u"]).toBeTruthy();
        expect(r.meta["failed:asset:u"]).toBeUndefined();
        expect(r.meta["backup:asset:u"]).toBeUndefined();
        expect(r.issues).toEqual([]);
      }
    });

    it("en un fondo espera a que pasen los días que tarda en publicarse su valor", async () => {
      const fund = asset("f", { priceSource: "fundinfo", isin: "ES0146309002", kind: "fund" });
      const sheet = (when: string) => `<span class="mod-ui-data-list__label">Price (EUR)</span><span class="mod-ui-data-list__value">210.50</span><div>Data delayed, as of ${when}.</div>`;
      const go = async () => {
        const asked: string[] = [];
        const { ops } = await syncMarket({ ...EMPTY_STATE, assets: [fund], prices: { f: [["2026-11-19", 212.2882]] } }, {}, async (url) => {
          asked.push(url.includes("fundinfo.com") ? "fundinfo" : "ft");
          return url.includes("fundinfo.com") ? fundinfo(url) : sheet("Nov 27 2026");
        }, true);
        return { asked, prices: ops.flatMap((o) => (o.op === "prices" ? [o.points] : [])) };
      };
      // fundinfo da el valor del viernes 20. El jueves 26 faltan tres sesiones: lo normal en un fondo.
      todayIs(2026, 11, 26);
      expect((await go()).asked).toEqual(["fundinfo"]);
      // El martes 1 ya faltan seis: se pregunta a Financial Times.
      todayIs(2026, 12, 1);
      const late = await go();
      expect(late.asked).toEqual(["fundinfo", "ft"]);
      expect(late.prices).toEqual([[["2026-11-20", 208.1853], ["2026-11-27", 210.5]]]);
    });
  });
});

describe("Binance e Indexa", () => {
  it("lee el cierre de las velas diarias con su fecha UTC", () => {
    const klines = JSON.stringify([
      [1795392000000, "0.00000308", "0.00000341", "0.00000302", "0.00000315", "1", 1795478399999],
      [1795478400000, "0.00000314", "0.00000329", "0.00000310", "0.00000319", "1", 1795564799999],
    ]);
    expect(parseBinanceKlines(klines)).toEqual([
      ["2026-11-23", 0.00000315],
      ["2026-11-24", 0.00000319],
    ]);
    expect(binanceCurrency("etheur")).toBe("EUR");
    expect(binanceCurrency("ETHUSDT")).toBe("USD");
  });

  const me = JSON.stringify({ email: "x", accounts: [{ account_number: "AAAA1111", status: "cancelled" }, { account_number: "BBBB2222", status: "active" }] });
  const portfolio = JSON.stringify({
    portfolio: { date: "2026-11-23", total_amount: 1 },
    instrument_accounts: [{ positions: [{ price: 22.05622, titles: 1, amount: 1, instrument: { identifier: "0192#0011", name: "Plan de prueba" } }] }],
  });

  it("de Indexa solo saca cuentas activas, y de la cartera el precio y la fecha", () => {
    expect(parseIndexaAccounts(me)).toEqual(["BBBB2222"]);
    const quotes = parseIndexaPortfolio(portfolio);
    expect(quotes).toEqual([{ identifier: "0192#0011", name: "Plan de prueba", price: 22.05622, date: "2026-11-23" }]);
    expect(pickIndexa(quotes, null).price).toBe(22.05622);
    expect(() => pickIndexa(quotes, "otro")).toThrow(/ninguna posición/);
  });

  it("actualiza el plan con una sola ronda de consultas y anota el fallo si la clave no vale", async () => {
    const plan: Asset = { id: "p", name: "Plan", kind: "fund", symbol: "0192#0011", isin: null, currency: "EUR", priceSource: "indexa", goalId: null, planExcluded: false, createdAt: "2026-01-01T00:00:00.000Z" };
    const state = { ...EMPTY_STATE, assets: [plan] };
    const good = await syncMarket(state, {}, async (url) => (url.endsWith("/users/me") ? me : portfolio), true);
    expect(good.ops.find((o) => o.op === "prices")).toMatchObject({ assetId: "p", points: [["2026-11-23", 22.05622]] });
    const bad = await syncMarket(state, {}, async () => Promise.reject(new Error("HTTP 401")), true);
    const failed = bad.ops.find((o) => o.op === "meta" && o.key === "failed:asset:p");
    expect(failed && failed.op === "meta" && JSON.parse(failed.value).message).toMatch(/rechaza la clave/);
  });
});

describe("fase 1: datos de mercado que podían quedar mal sin aviso", () => {
  const asset = (id: string, patch: Partial<Asset>): Asset => ({ id, name: id, kind: "etf", symbol: null, isin: null, currency: "EUR", priceSource: "xetra", goalId: null, planExcluded: false, createdAt: "2026-01-01T00:00:00.000Z", ...patch });
  const yahoo = (symbol: string, close: number, splits?: object, currency = "USD") =>
    JSON.stringify({ chart: { error: null, result: [{ meta: { currency, symbol, gmtoffset: 0 }, timestamp: [Date.UTC(2026, 10, 23) / 1000], events: splits ? { splits } : undefined, indicators: { quote: [{ close: [close] }] } }] } });

  it("en la primera descarga de una acción se piden sus splits: las bolsas dan el histórico ya ajustado", async () => {
    const state = { ...EMPTY_STATE, assets: [asset("n", { priceSource: "nasdaq", symbol: "NVDA", currency: "USD", kind: "stock" })] };
    const get = async (url: string) =>
      url.includes("api.nasdaq.com")
        ? JSON.stringify({ data: { tradesTable: { rows: [{ date: "11/23/2026", close: "$140.00" }, { date: "06/07/2024", close: "$120.89" }] } } })
        : yahoo("NVDA", 140, { a: { date: Date.UTC(2024, 5, 10) / 1000, numerator: 10, denominator: 1 } });
    const { ops } = await syncMarket(state, {}, get, true);
    expect(ops.find((o) => o.op === "splits")).toMatchObject({ assetId: "n", points: [["2024-06-10", 10]] });
    // Los precios no se reescalan: ya venían ajustados.
    expect(ops.find((o) => o.op === "prices")).toMatchObject({ points: [["2024-06-07", 120.89], ["2026-11-23", 140]] });
  });

  it("un activo en otra divisa que la de su bolsa no se valora: se avisa", async () => {
    const state = { ...EMPTY_STATE, assets: [asset("x", { priceSource: "nasdaq", symbol: "AAPL", currency: "EUR", kind: "stock" })] };
    const { ops, issues } = await syncMarket(state, {}, async () => "{}", true);
    expect(ops.some((o) => o.op === "prices")).toBe(false);
    expect(issues[0]!.message).toMatch(/cotiza en USD/);
  });

  it("Yahoo: no se guardan precios de otra divisa, ni se sustituye lo guardado por algo más corto", async () => {
    const usd = { ...EMPTY_STATE, assets: [asset("y", { priceSource: "yahoo", symbol: "AAPL", currency: "EUR" })] };
    const r1 = await syncMarket(usd, {}, async () => yahoo("AAPL", 200), true);
    expect(r1.ops.some((o) => o.op === "prices")).toBe(false);
    expect(r1.issues[0]!.message).toMatch(/cotiza en USD/);
  });

  it("Binance: un par contra otra criptomoneda se rechaza en vez de tomarlo por dólares", () => {
    expect(binanceCurrency("ETHUSDC")).toBe("USD");
    expect(binanceCurrency("BTCJPY")).toBe("JPY");
    expect(() => binanceCurrency("ETHBTC")).toThrow(/no cotiza en euros ni en dólares/);
  });
});
