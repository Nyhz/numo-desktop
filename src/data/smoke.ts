import { invoke } from "@tauri-apps/api/core";
import { parseTxCsv, planImport, txsToCsv } from "../../shared/csv.ts";
import { todayIso } from "../../shared/dates.ts";
import { makeDemo } from "./demo.ts";
import { ecbRates } from "./market.ts";
import { backend, closeYear, closingOf, derive, getApp, importPlan, removeAccount, removeTx, reopenYear, saveAccount, saveAsset, saveTx, setLoaded, setPrice } from "./store.ts";

/**
 * Prueba de humo de la app real (NUMO_SMOKE=1 con NUMO_DATA_DIR apuntando a
 * una carpeta temporal): escribe en SQLite a través del núcleo nativo, vuelve a
 * leer del disco y comprueba que lo guardado es lo que se ve. Después cierra la app.
 */
export async function runSmoke(): Promise<void> {
  const log: string[] = [];
  const check = (name: string, cond: boolean, detail = "") => {
    log.push(`${cond ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
    if (!cond) throw new Error(name);
  };
  let ok = true;
  try {
    const fresh = await backend.load();
    check("base de datos nueva y vacía", fresh.state.accounts.length === 0 && fresh.state.txs.length === 0);

    const acct = await saveAccount({ name: "Prueba", institution: "", kind: "broker", currency: "EUR", trackCash: true, archived: false });
    const fund = await saveAccount({ name: "Colchón", institution: "", kind: "emergency", currency: "EUR", trackCash: false, archived: false });
    check("crear cuentas", acct.ok && fund.ok);
    check("solo el fondo de emergencia lleva efectivo", acct.ok && !acct.value.trackCash && fund.ok && fund.value.trackCash);
    const asset = await saveAsset({ name: "Activo de prueba", kind: "stock", symbol: null, isin: null, currency: "USD", priceSource: "manual" });
    check("crear activo", asset.ok);
    if (!acct.ok || !fund.ok || !asset.ok) return;

    const dep = await saveTx({ date: "2024-01-02", type: "deposit", accountId: fund.value.id, amount: 5000, currency: "EUR" });
    const brokerDep = await saveTx({ date: "2024-01-02", type: "deposit", accountId: acct.value.id, amount: 5000, currency: "EUR" });
    check("rechazar un ingreso en un bróker", !brokerDep.ok);
    const buy = await saveTx({ date: "2024-01-03", type: "buy", accountId: acct.value.id, assetId: asset.value.id, quantity: 10, price: 110, currency: "USD", fxRate: 1.1, fee: 1.5, feeCurrency: "EUR" });
    const bad = await saveTx({ date: "2024-01-03", type: "buy", accountId: acct.value.id, assetId: asset.value.id, quantity: 1, currency: "USD" });
    check("guardar ingreso y compra", dep.ok && buy.ok);
    check("rechazar una compra sin precio", !bad.ok);
    check("guardar precio manual", (await setPrice(asset.value.id, "2024-06-03", 121)).ok);

    // Lo importante: releer del disco, no de la memoria.
    const disk = await backend.load();
    check("releer del disco", disk.state.accounts.length === 2 && disk.state.assets.length === 1 && disk.state.txs.length === 2, `${disk.state.txs.length} operaciones`);
    const saved = disk.state.txs.find((t) => t.type === "buy");
    check("los campos sobreviven al viaje", saved?.quantity === 10 && saved.price === 110 && saved.fxRate === 1.1 && saved.fee === 1.5 && saved.feeCurrency === "EUR" && saved.assetId === asset.value.id);
    check("los booleanos vuelven como booleanos", disk.state.accounts.find((a) => a.kind === "emergency")?.trackCash === true && disk.state.accounts[0]!.archived === false);
    check("el precio manual está guardado", disk.state.prices[asset.value.id]?.[0]?.[1] === 121);

    const d = derive(disk.state, null);
    check("coste FIFO en EUR", d.positions[0]?.costEur === 1001.5, String(d.positions[0]?.costEur));
    check("la compra del bróker no toca el fondo", d.timeline.cash.get(fund.value.id)?.at(-1) === 5000 && !d.timeline.cash.has(acct.value.id));

    // Lote todo-o-nada: una operación que apunta a una cuenta inexistente no deja nada a medias.
    let rejected = false;
    try {
      await backend.apply([
        { op: "meta", key: "smoke", value: "1" },
        { op: "putTx", row: { ...saved!, id: "huérfana", accountId: "no-existe" } },
      ]);
    } catch {
      rejected = true;
    }
    const after = await backend.load();
    check("un lote con un error no guarda nada", rejected && after.meta.smoke === undefined && after.state.txs.length === 2);

    // Historial: cada alta queda anotada con su fila, y un guardado fallido no deja rastro.
    const log0 = await backend.changes({ table: "txs" });
    check("el historial anota las operaciones nuevas", log0.length === 2 && log0.every((c) => c.action === "insert" && c.before == null) && log0.some((c) => c.id === (buy.ok ? buy.value.id : "") && c.after?.quantity === 10 && c.after.accountId === acct.value.id), `${log0.length} cambios`);

    // Cierre de ejercicio: guarda las cifras, avisa antes de cambiar sus operaciones y enseña la diferencia.
    const closing = await closeYear(2024);
    check("cerrar un ejercicio", closing.ok && (await backend.load()).state.closings.some((c) => c.year === 2024 && c.id === "cierre-2024" && typeof c.figures.totals.netGainEur === "number"), closing.ok ? "" : closing.error);
    check("un año sin terminar no se cierra", !(await closeYear(+todayIso().slice(0, 4))).ok);
    const edit = buy.ok ? { ...buy.value, quantity: 4 } : null;
    const guarded = await saveTx(edit, edit?.id);
    check("cambiar una operación de un año cerrado pide confirmación", !guarded.ok && guarded.code === "closed" && (await backend.load()).state.txs.find((t) => t.type === "buy")?.quantity === 10);
    const sold = await saveTx({ date: "2024-09-02", type: "sell", accountId: acct.value.id, assetId: asset.value.id, quantity: 4, price: 130, currency: "USD", fxRate: 1.1 }, undefined, { closedOk: true });
    const drift = closingOf(getApp().loaded.state, 2024).drift;
    check("un cambio en un año cerrado se nota, línea a línea", sold.ok && !!drift && drift.lines.some((l) => l.kind === "gain" && l.change === "added") && drift.totals.some((t) => t.key === "saleValueEur"), JSON.stringify(drift?.totals.map((t) => t.key)));
    check("dar por buenas las cifras nuevas", (await closeYear(2024)).ok && closingOf(getApp().loaded.state, 2024).drift == null);
    const log1 = await backend.changes({ table: "year_closings" });
    check("el cierre y su actualización quedan en el historial", log1.length === 2 && log1[0]!.action === "update" && log1[1]!.action === "insert");
    if (sold.ok) await removeTx(sold.value.id, { closedOk: true });
    check("reabrir el ejercicio", (await reopenYear(2024)).ok && (await backend.load()).state.closings.length === 0);
    const log2 = await backend.changes({ table: "txs", id: sold.ok ? sold.value.id : "" });
    check("una operación borrada conserva en el historial cómo era", log2.length === 2 && log2[0]!.action === "delete" && log2[0]!.before?.price === 130 && log2[0]!.after == null);

    // Importación de 100+ operaciones de una vez, y vuelta a exportar.
    const demo = makeDemo(todayIso());
    const parsed = parseTxCsv(txsToCsv(demo));
    check("el CSV de ejemplo se analiza sin errores", parsed.errors.length === 0, `${parsed.rows.length} filas`);
    const imported = await importPlan(planImport(parsed.rows, getApp().loaded.state));
    check("importar el CSV", imported.ok, imported.ok ? `${imported.value.imported} operaciones` : imported.error);
    const again = await importPlan(planImport(parsed.rows, getApp().loaded.state));
    check("reimportar el mismo CSV no duplica nada", again.ok && again.value.imported === 0 && again.value.skipped === demo.txs.length, again.ok ? `${again.value.skipped} saltadas` : again.error);
    const big = await backend.load();
    check("todo lo importado está en disco", big.state.txs.length === 2 + demo.txs.length && big.state.accounts.length === 2 + demo.accounts.length);
    const bulk = (await backend.changes({ table: "txs", limit: 5 })).map((c) => c.batch);
    check("lo importado de una vez comparte número en el historial", bulk.length === 5 && new Set(bulk).size === 1);

    const removed = await removeTx(buy.ok ? buy.value.id : "");
    check("borrar una operación", removed.ok && (await backend.load()).state.txs.length === 1 + demo.txs.length);

    // Borrar una cuenta se lleva sus operaciones, y el historial las conserva.
    const all = (await backend.load()).state;
    const victim = all.txs.find((x) => x.accountId !== acct.value.id && x.accountId !== fund.value.id)!;
    await removeAccount(victim.accountId);
    const gone = await backend.changes({ table: "txs", id: victim.id, limit: 1 });
    check("un borrado en cascada queda en el historial", !(await backend.load()).state.txs.some((x) => x.id === victim.id) && gone[0]?.action === "delete" && gone[0].before?.accountId === victim.accountId);

    // La carpeta de la nube: guarda una copia que sigue a cada cambio y los informes cerrados.
    const info = await backend.info();
    const dir = `${info.dbPath.replace(/[\\/][^\\/]*$/, "")}${info.dbPath.includes("\\") ? "\\" : "/"}nube-prueba`;
    await backend.apply([{ op: "meta", key: "cloud:dir", value: dir }]);
    setLoaded(await backend.load());
    const day = new Date().toISOString().slice(0, 10);
    const copies = await backend.backupStatus(true);
    check("copia diaria en este equipo y copia en la carpeta de la nube", copies.localLast === day && copies.cloudLast === day && !copies.localError && !copies.cloudError && !copies.cloudOwner && !!copies.cloudDir?.includes("nube-prueba"), JSON.stringify(copies));
    const cloudCopy = (await backend.backups()).find((b) => b.place === "cloud");
    check("la copia de la nube se ofrece para restaurar", !!cloudCopy && cloudCopy.name === `numo-${day}.db`);
    const archived = await backend.archiveReport("numo-informe-2024.xlsx", new Uint8Array([80, 75, 3, 4]));
    check("el informe de un ejercicio cerrado se guarda en la carpeta de la nube", !!archived && /ejercicios[\\/]numo-informe-2024\.xlsx$/.test(archived), archived ?? "sin carpeta");
    if (cloudCopy) {
      // Lo que se registra después llega a la copia de hoy; lo que no ha dado tiempo a copiar, no.
      const count = (await backend.load()).state.txs.length;
      const copied = await saveTx({ date: "2025-02-03", type: "deposit", accountId: fund.value.id, amount: 1, currency: "EUR" });
      await backend.backupStatus(true);
      const late = await saveTx({ date: "2025-02-04", type: "deposit", accountId: fund.value.id, amount: 2, currency: "EUR" });
      await backend.restoreBackup(cloudCopy.path);
      const back = await backend.load();
      setLoaded(back);
      check(
        "la copia de la nube sigue a cada cambio, y restaurarla conserva la carpeta de este equipo",
        copied.ok && late.ok && back.state.txs.length === count + 1 && back.state.txs.some((x) => x.id === copied.value.id) && back.meta["cloud:dir"] === dir,
        `${back.state.txs.length} operaciones`,
      );
      const seen = (await backend.changes({ limit: 1 }))[0]?.seq ?? 0;
      await saveTx({ date: "2025-02-05", type: "deposit", accountId: fund.value.id, amount: 3, currency: "EUR" });
      check("tras restaurar, el historial sigue anotando", ((await backend.changes({ limit: 1 }))[0]?.seq ?? 0) > seen);
      // Decir que Numo se usa en este equipo sube su copia y no deja a nadie más como dueño de la carpeta.
      await backend.cloudClaim();
      const mine = await backend.backupStatus(false);
      check("este equipo es el que usa la carpeta de la nube", !mine.cloudOwner && !mine.cloudError && mine.cloudLast === day, JSON.stringify(mine));
    }

    // Red: tipos de cambio del BCE a través del núcleo nativo.
    try {
      const usd = (await ecbRates(backend.httpGet, ["USD"], "2024-01-02")).get("USD") ?? [];
      check("tipos de cambio del BCE", usd.length > 100 && usd[0]![0] === "2024-01-02", `${usd.length} días`);
    } catch (e) {
      log.push(`aviso tipos de cambio del BCE no disponibles: ${e instanceof Error ? e.message : e}`);
    }
    let blocked = false;
    try {
      await backend.httpGet("https://example.com/");
    } catch {
      blocked = true;
    }
    check("la red está limitada a los servidores de mercado", blocked);
  } catch (e) {
    ok = false;
    log.push(`excepción: ${e instanceof Error ? e.message : String(e)}`);
  }
  await invoke("smoke_done", { ok, report: log.join("\n") });
}
