#!/usr/bin/env node
// Prueba de pantallas (`pnpm test:ui`). Se lanza a mano tras cambios grandes; no forma parte de la CI.
// Arranca la vista previa web (la de `pnpm dev:web`, con la cartera de ejemplo) en un puerto libre,
// recorre todas las pantallas y los diálogos principales con un navegador sin ventana, y falla si
// algo está roto: errores en la consola, pantallas vacías, desbordes o interacciones que no responden.
//
//   pnpm test:ui --solo informes       solo las comprobaciones cuyo nombre contiene el texto
//   pnpm test:ui --salida ./capturas   carpeta de las capturas (por defecto <temporal>/pantallas, que se rehace)
//   pnpm test:ui --visible             con el navegador a la vista (necesita un navegador completo)
//   NUMO_CHROME=/ruta/al/ejecutable    navegador que se usa, por delante de los que se encuentren
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const valor = (nombre) => (args.includes(nombre) ? args[args.indexOf(nombre) + 1] : undefined);
const SOLO = valor("--solo")?.toLowerCase();
const SALIDA = valor("--salida") ? resolve(valor("--salida")) : join(tmpdir(), "pantallas");
const VISIBLE = args.includes("--visible");
const [ANCHO, ESTRECHO, ALTO] = [1440, 1040, 900]; // ventana habitual y ventana al mínimo (el menú se contrae solo)

/** Mensajes de consola que se dan por buenos (expresiones regulares), cada uno con su porqué. Hoy, ninguno. */
const IGNORED = [];
/** Textos que delatan una pantalla rota: los estados de error de la app y valores sin formatear. */
const ROTO = [/No se pudo abrir la base de datos/, /Este activo ya no existe/, /\bNaN\b/, /\bundefined\b/, /Invalid Date/, /\[object Object\]/];
/** Pantallas (las rutas de src/App.tsx): ruta, rótulo de la cabecera y, si es otro, nombre de la comprobación. */
const PANTALLAS = [
  ["/", "Resumen"], ["/posiciones", "Posiciones"], ["/activo/demo-world", "Posiciones", "Activo"], ["/operaciones", "Operaciones"], ["/plan", "Plan"],
  ["/inmuebles", "Inmuebles"], ["/informes", "Informes"], ["/activos", "Activos"], ["/cuentas", "Cuentas"], ["/ajustes", "Ajustes"],
];

// ── Navegador ──────────────────────────────────────────────────────────────

const lista = (dir) => (existsSync(dir) ? readdirSync(dir) : []);
const esArchivo = (ruta) => statSync(ruta, { throwIfNoEntry: false })?.isFile() ?? false;

/** El ejecutable de una carpeta de navegador de Playwright (chromium-1234/chrome-…/…), en cualquier sistema. */
function ejecutableEn(dir) {
  for (const sub of lista(dir).map((s) => join(dir, s)).filter((s) => statSync(s).isDirectory())) {
    const sueltos = ["chrome-headless-shell", "headless_shell", "chrome"].flatMap((n) => [join(sub, n), join(sub, `${n}.exe`)]);
    const apps = lista(sub).filter((n) => n.endsWith(".app")).map((app) => join(sub, app, "Contents/MacOS", app.slice(0, -4)));
    const bin = [...sueltos, ...apps].find(esArchivo);
    if (bin) return bin;
  }
}

/** Navegadores disponibles, por orden de preferencia. `completo`: con ventana (el «headless shell» no la tiene). */
function navegadores() {
  const env = process.env;
  const hay = [];
  if (env.NUMO_CHROME && esArchivo(env.NUMO_CHROME)) hay.push({ ruta: env.NUMO_CHROME, completo: !/headless[-_]shell/.test(env.NUMO_CHROME) });
  else if (env.NUMO_CHROME) console.warn(`NUMO_CHROME apunta a «${env.NUMO_CHROME}», que no existe: se busca otro navegador.`);
  // Los que haya descargado Playwright: primero la revisión más nueva y, a igualdad, el que no tiene ventana.
  const cache = env.PLAYWRIGHT_BROWSERS_PATH ?? (process.platform === "darwin" ? join(homedir(), "Library/Caches/ms-playwright") : process.platform === "win32" ? join(env.LOCALAPPDATA ?? "", "ms-playwright") : join(homedir(), ".cache/ms-playwright"));
  const rev = (d) => Number(d.split("-").pop());
  for (const d of lista(cache).filter((d) => /^chromium(_headless_shell)?-\d+$/.test(d)).sort((a, b) => rev(b) - rev(a) || b.length - a.length)) {
    const ruta = ejecutableEn(join(cache, d));
    if (ruta) hay.push({ ruta, completo: !d.includes("shell") });
  }
  // Chrome, Chromium o Edge instalados en el sistema, en sus sitios de siempre.
  const en = (carpetas, rutas) => carpetas.filter(Boolean).flatMap((c) => rutas.map((r) => join(c, r)));
  const sistema =
    process.platform === "darwin" ? en(["/Applications", join(homedir(), "Applications")], ["Google Chrome.app/Contents/MacOS/Google Chrome", "Chromium.app/Contents/MacOS/Chromium", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge"])
    : process.platform === "win32" ? en([env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA], ["Google/Chrome/Application/chrome.exe", "Chromium/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"])
    : en(["/usr/bin", "/usr/local/bin", "/snap/bin"], ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]);
  return [...hay, ...sistema.filter(esArchivo).map((ruta) => ({ ruta, completo: true }))];
}

/** Abre el navegador, o explica cómo conseguir uno y devuelve null. */
async function abrirNavegador() {
  const hay = navegadores();
  const completo = VISIBLE ? hay.find((n) => n.completo) : null;
  if (VISIBLE && !completo && hay.length) console.warn("--visible necesita un navegador completo y solo hay uno sin ventana: se sigue sin ventana.");
  const ruta = (completo ?? hay[0])?.ruta;
  // Si no se ha encontrado ninguno, último intento: el Chrome que sepa localizar Playwright.
  const opciones = ruta ? { executablePath: ruta, headless: !completo } : { channel: "chrome", headless: !VISIBLE };
  try {
    return { navegador: await chromium.launch(opciones), ruta: ruta ?? "Chrome del sistema" };
  } catch (e) {
    console.error(ruta ? `No se pudo abrir el navegador ${ruta}:\n  ${String(e.message).split("\n")[0]}` : "No se ha encontrado ningún navegador para la prueba (Chromium de Playwright, Chrome, Chromium o Edge).");
    console.error("Descarga uno con:  pnpm dlx playwright install chromium-headless-shell\no indica el tuyo:   NUMO_CHROME=/ruta/al/ejecutable pnpm test:ui");
    return null;
  }
}

// ── Vista previa ───────────────────────────────────────────────────────────

/** Vite con la configuración del proyecto, pero en un puerto libre: el 4400 puede tenerlo ocupado `pnpm dev`. */
async function arrancarVista() {
  const servidor = await createServer({
    root: RAIZ,
    configFile: join(RAIZ, "vite.config.ts"),
    logLevel: "error",
    // Caché propia, para no pisar la del servidor de desarrollo si está abierto a la vez.
    cacheDir: join(RAIZ, "node_modules/.vite-pantallas"),
    // Puerto 0: el sistema da uno libre. Sin vigilar archivos ni recarga en caliente: la prueba ve el código tal como estaba al cargarlo.
    server: { host: "127.0.0.1", port: 0, strictPort: false, open: false, hmr: false, watch: null, forwardConsole: false },
  });
  await servidor.listen();
  const url = servidor.resolvedUrls.local[0];
  for (let i = 0; !(await fetch(url).then((r) => r.ok, () => false)); i++) {
    if (i > 100) throw new Error(`La vista previa no responde en ${url}`);
    await new Promise((r) => setTimeout(r, 150));
  }
  return { servidor, url };
}

// ── Utilidades de la prueba ────────────────────────────────────────────────

let page; // la pestaña del navegador (Page de Playwright); la abre main
let base = "";
let cargas = 0;
const slug = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
// Esperas y pulsaciones que, si no llegan, dicen qué faltaba en vez del «Timeout» de Playwright.
const ver = (loc, que) => loc.first().waitFor({ state: "visible" }).catch(() => assert.fail(`no aparece ${que}`));
const hasta = (fn, que, arg) => page.waitForFunction(fn, arg).catch(() => assert.fail(que));
const pulsar = (loc, que) => loc.click().catch(() => assert.fail(`no se puede pulsar ${que}`));
const dialogo = () => page.locator("dialog[open]");
const titulo = (texto) => ver(dialogo().getByRole("heading", { name: texto }), `el diálogo «${texto}»`);
const cerrado = () => dialogo().waitFor({ state: "detached" }).catch(() => assert.fail("el diálogo no se cierra"));
const filas = () => page.locator('main [role="row"][tabindex="0"]'); // las filas de tabla que se abren con Intro
const textoPantalla = () => page.locator("main .screen").innerText();
const cambia = (antes, que) => hasta((t) => document.querySelector("main .screen")?.innerText !== t, que, antes);

/** Deja que la pantalla se asiente: un par de fotogramas y las transiciones en curso (el menú, al contraerse), sin esperar más de 2 s. */
const asentar = () =>
  page.evaluate(async () => {
    for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
    const enCurso = document.getAnimations().filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime)).map((a) => a.finished.catch(() => {}));
    await Promise.race([Promise.all(enCurso), new Promise((r) => setTimeout(r, 2000))]);
    await new Promise((r) => requestAnimationFrame(r));
  });

/** Carga una pantalla desde cero (sin animación de arranque, con el almacenamiento limpio) y espera a que esté pintada. */
async function abrir(ruta, tema = "dark") {
  await page.setViewportSize({ width: ANCHO, height: ALTO });
  // `tema` lo lee el guion de inicio (ver main); `n` cambia en cada carga para que no sea un simple cambio de «#».
  await page.goto(`${base}?splash=off&tema=${tema}&n=${++cargas}#${ruta}`, { waitUntil: "networkidle", timeout: 30_000 });
  await hasta(() => !document.documentElement.dataset.splash && document.getElementById("root").innerText.trim().length > 20, "la app no llega a pintarse");
  await asentar();
  assert((await page.evaluate(() => document.documentElement.dataset.theme ?? "dark")) === tema, `no se aplica el tema ${tema}`);
}

/** Lo que toda pantalla debe cumplir: su rótulo, contenido, ningún estado de error y nada que se salga a lo ancho. */
async function revisar(rotulo) {
  const r = await page.evaluate(() => {
    const el = document.querySelector("main .screen");
    const sobra = (e) => (e ? e.scrollWidth - e.clientWidth : 0);
    // La página no se desplaza (lo hace el panel): se miran la página, la cabecera y el panel.
    const anchos = { "la página": sobra(document.documentElement), "la cabecera": sobra(document.querySelector("main > header")), "el panel": sobra(window.__panel()) };
    return { texto: document.body.innerText, cabecera: document.querySelector("main > header")?.innerText ?? "", letras: el?.innerText.trim().length ?? 0, alto: el?.getBoundingClientRect().height ?? 0, anchos };
  });
  const roto = ROTO.map((re) => re.exec(r.texto)).find(Boolean);
  assert(!roto, `en pantalla se lee «${roto?.[0]}»`);
  assert(r.letras > 40 && r.alto > 100, `la pantalla está vacía (${r.letras} letras, ${Math.round(r.alto)} px de alto)`);
  assert(r.cabecera.includes(rotulo), `la cabecera no dice «${rotulo}»`);
  for (const [donde, px] of Object.entries(r.anchos)) assert(px <= 0, `${donde} se desborda ${px} px a lo ancho con la ventana a ${page.viewportSize().width} px`);
}

/** Captura de la pantalla entera: como se desplaza el panel y no la página, se estira la ventana lo que haga falta. */
async function captura(nombre) {
  const { width, height } = page.viewportSize();
  const extra = await page.evaluate(() => (window.__panel()?.scrollHeight ?? 0) - (window.__panel()?.clientHeight ?? 0));
  if (extra > 0) await page.setViewportSize({ width, height: Math.min(height + extra, 8000) });
  if (extra > 0) await asentar();
  await page.screenshot({ path: join(SALIDA, `${nombre}.png`), animations: "disabled" });
  if (extra > 0) await page.setViewportSize({ width, height });
}

/** Dibuja el patrón del modo privado (una L de cinco puntos) arrastrando el ratón por la cuadrícula. */
async function dibujarPatron() {
  const caja = await page.locator("dialog[open] svg[role=img]").boundingBox();
  const punto = (i) => [caja.x + (caja.width * ((i % 3) * 2 + 1)) / 6, caja.y + (caja.height * (Math.floor(i / 3) * 2 + 1)) / 6];
  await page.mouse.move(...punto(0));
  await page.mouse.down();
  for (const i of [1, 2, 5, 8]) await page.mouse.move(...punto(i), { steps: 4 });
  await hasta(() => document.querySelectorAll("dialog[open] .pattern-dot").length === 5, "el patrón no recoge los cinco puntos dibujados");
  await page.mouse.up();
}

// ── Comprobaciones ─────────────────────────────────────────────────────────

const checks = [];
/** `conocido`: un defecto de la app ya sabido; se avisa, pero no hace fallar la prueba. */
const check = (nombre, fn, { conocido = false } = {}) => checks.push({ nombre, fn, conocido });

for (const [ruta, rotulo, nombre = rotulo] of PANTALLAS)
  for (const tema of ["dark", "light"])
    check(`pantalla ${nombre} · ${tema === "dark" ? "oscuro" : "claro"}`, async () => {
      await abrir(ruta, tema);
      await revisar(rotulo);
      await captura(slug(nombre) + (tema === "light" ? "-claro" : ""));
      await page.setViewportSize({ width: ESTRECHO, height: ALTO });
      await asentar();
      await revisar(rotulo);
    });

check("operación nueva: N abre el diálogo y se cambia de tipo", async () => {
  await abrir("/");
  await page.keyboard.press("n");
  await titulo("Nueva operación");
  const tipos = await dialogo().getByRole("radiogroup", { name: "Tipo de operación" }).getByRole("radio").all();
  assert(tipos.length >= 3, "faltan tipos de operación");
  for (const tipo of tipos) {
    const nombre = await tipo.innerText();
    await pulsar(tipo, `el tipo «${nombre}»`);
    await hasta((el) => el.getAttribute("aria-checked") === "true", `el tipo «${nombre}» no queda elegido`, await tipo.elementHandle());
    assert((await dialogo().locator(".dialog-body [data-field]").count()) >= 3, `con «${nombre}» el formulario se queda sin campos`);
  }
  await pulsar(dialogo().getByRole("radio", { name: "Dividendo", exact: true }), "el tipo «Dividendo»");
  await ver(dialogo().locator('[data-field="taxSource"]'), "el campo de retención en origen de un dividendo");
  assert((await dialogo().locator('[data-field="quantity"]').count()) === 0, "un dividendo no debería pedir participaciones");
  await pulsar(dialogo().getByRole("radio", { name: "Compra", exact: true }), "el tipo «Compra»");
  await ver(dialogo().locator('[data-field="quantity"]'), "el campo de participaciones de una compra");
  await captura("dialogo-operacion");
});

check("operación nueva: un valor inválido marca el campo y Esc pide confirmación; Intro en una fila la edita", async () => {
  await abrir("/operaciones");
  await page.keyboard.press("n");
  await titulo("Nueva operación");
  await dialogo().locator('[data-field="quantity"]').fill("abc");
  await pulsar(dialogo().getByRole("button", { name: "Guardar", exact: true }), "«Guardar»");
  await ver(dialogo().locator('[data-field="quantity"][aria-invalid="true"]'), "el campo de participaciones marcado como inválido");
  await ver(dialogo().getByRole("alert"), "el mensaje de error");
  await page.keyboard.press("Escape");
  await ver(dialogo().getByText("Hay cambios sin guardar"), "el aviso de cambios sin guardar al pulsar Esc");
  await page.keyboard.press("Escape");
  await cerrado();
  await filas().first().focus();
  await page.keyboard.press("Enter");
  await titulo(/^Editar /);
  await page.keyboard.press("Escape"); // sin cambios, se cierra a la primera
  await cerrado();
});

check("activos: «+ Activo» abre el diálogo e Intro en la primera fila abre el activo", async () => {
  await abrir("/activos");
  await pulsar(page.getByRole("button", { name: "Activo", exact: true }), "el botón «+ Activo»");
  await titulo("Añadir activo");
  await ver(dialogo().locator('[data-field="name"]'), "el campo del nombre");
  await captura("dialogo-activo");
  await pulsar(dialogo().getByRole("button", { name: "Cancelar", exact: true }), "«Cancelar»");
  await cerrado();
  const nombre = (await filas().first().innerText()).split("\n")[0].trim();
  await filas().first().focus();
  await page.keyboard.press("Enter");
  await hasta(() => location.hash.startsWith("#/activo/"), "Intro en la fila no lleva a la pantalla del activo");
  await ver(page.locator("main .screen").getByText(nombre, { exact: true }), `el nombre del activo («${nombre}») en su pantalla`);
  await asentar();
  await revisar("Posiciones");
});

check("cuentas: «+ Cuenta» abre el diálogo y una tarjeta abre la suya", async () => {
  await abrir("/cuentas");
  await pulsar(page.getByRole("button", { name: "Cuenta", exact: true }), "el botón «+ Cuenta»");
  await titulo("Nueva cuenta");
  await pulsar(dialogo().getByRole("button", { name: "Crear cuenta", exact: true }), "«Crear cuenta»");
  await ver(dialogo().locator('[data-field="name"][aria-invalid="true"]'), "el nombre marcado al crear una cuenta sin nombre");
  await captura("dialogo-cuenta");
  await page.keyboard.press("Escape");
  await cerrado();
  await page.locator('main section[role="button"]').first().focus();
  await page.keyboard.press("Enter");
  await titulo("Editar cuenta");
});

check("informes: cambiar de ejercicio y de pestaña", async () => {
  await abrir("/informes");
  const ejercicio = page.locator('select[aria-label="Ejercicio"]');
  const actual = await ejercicio.inputValue();
  const otro = (await ejercicio.locator("option").allInnerTexts()).find((y) => y !== actual);
  assert(otro, "no hay otro ejercicio que elegir");
  let antes = await textoPantalla();
  await ejercicio.selectOption(otro);
  await cambia(antes, `el informe no cambia al elegir el ejercicio ${otro}`);
  assert((await textoPantalla()).includes(otro), `el informe no enseña el ejercicio ${otro}`);
  const tabs = await page.getByRole("radiogroup", { name: "Qué tabla se muestra" }).getByRole("radio").all();
  assert(tabs.length >= 2, "faltan las pestañas del informe");
  for (const tab of [...tabs.slice(1), tabs[0]]) {
    const nombre = await tab.innerText();
    antes = await textoPantalla();
    await pulsar(tab, `la pestaña «${nombre}»`);
    await cambia(antes, `la pestaña «${nombre}» no cambia la tabla`);
    await asentar();
    await revisar("Informes");
    await captura(`informes-${slug(nombre)}`);
  }
});

check("resumen: el índice de la leyenda se cambia por otro, por un activo propio o por nada; el desglose cuadra", async () => {
  await abrir("/");
  const boton = page.locator('button[aria-haspopup="menu"][title^="Elegir con qué se compara"]');
  const elegir = async (nombre) => {
    await pulsar(boton, "el desplegable del índice");
    await pulsar(page.getByRole("menuitemradio", { name: nombre }), `«${nombre}» en el desplegable del índice`);
    await page.getByRole("menu").waitFor({ state: "detached" }).catch(() => assert.fail("el desplegable del índice no se cierra"));
  };
  const rotulo = () => boton.innerText().then((t) => t.trim());
  assert((await rotulo()) === "MSCI World", "sin elegir nada, la rentabilidad no se compara con el MSCI World");
  await elegir("S&P 500");
  assert((await rotulo()) === "S&P 500", "la leyenda no cambia al S&P 500");
  await elegir(/Bitcoin/);
  assert((await rotulo()) === "Bitcoin", "no se puede comparar con un activo de la cartera");
  await captura("resumen-frente-a-un-activo");
  await elegir("Sin comparar");
  assert((await rotulo()) === "Sin comparar", "no se puede dejar de comparar");
  // Lo elegido se recuerda: sigue ahí aunque se cambie de modo y se vuelva.
  await pulsar(page.getByRole("radio", { name: "Patrimonio" }), "el modo «Patrimonio»");
  await pulsar(page.getByRole("radio", { name: "Rentabilidad" }), "el modo «Rentabilidad»");
  assert((await rotulo()) === "Sin comparar", "lo elegido no se recuerda al cambiar de modo");
  await elegir("MSCI World");
  // El desglose de la ganancia: sus cuatro partes suman el total de la tarjeta.
  const tarjeta = page.locator("section", { hasText: "De dónde viene la ganancia" }).last();
  await ver(tarjeta, "la tarjeta «De dónde viene la ganancia»");
  const cifra = (t) => Number(t.replace(/[^0-9,−-]/g, "").replace("−", "-").replace(",", "."));
  const pie = (await tarjeta.locator('[role="row"]').last().innerText()).split("\n").map((t) => t.trim()).filter(Boolean);
  assert(pie[0] === "Toda la cartera", "la tabla del desglose no acaba en «Toda la cartera»");
  const [total, ...partes] = pie.slice(1).map(cifra).reverse();
  assert(partes.length === 4 && Math.abs(partes.reduce((a, b) => a + b, 0) - total) < 0.03, `las partes del desglose (${partes.join(" + ")}) no suman el total (${total})`);
  await revisar("Resumen");
});

check("plan: la proyección dibuja el margen y dice cuánto se podría retirar", async () => {
  await abrir("/plan");
  const tarjeta = page.locator("section", { hasText: "Proyección del patrimonio" }).last();
  await ver(tarjeta, "la tarjeta de la proyección");
  await tarjeta.scrollIntoViewIfNeeded();
  const tabla = tarjeta.getByRole("table", { name: "La proyección en cada escenario" });
  const cabeceras = () => tabla.getByRole("columnheader").allInnerTexts();
  assert.deepEqual((await cabeceras()).map((t) => t.split(" · ")[0]), ["Pesimista", "Central", "Optimista"], "la proyección no enseña los tres escenarios");
  const retirada = () => tabla.getByRole("row").nth(2).innerText();
  let antes = await retirada();
  assert(antes.startsWith("Podrías retirar al mes"), "falta la fila de lo que se podría retirar al mes");
  await pulsar(tarjeta.getByRole("radio", { name: "4 %", exact: true }), "retirar el 4 %");
  await hasta((t) => !document.body.innerText.includes(t), "cambiar el porcentaje de retirada no cambia la cifra", antes);
  // Con un objetivo, la tabla dice cuándo se llega en cada escenario.
  await tarjeta.getByLabel("Objetivo (opcional)").fill("300.000");
  await ver(tabla.getByRole("row").nth(3), "la fila del objetivo en la proyección");
  await captura("plan-proyeccion");
  // Sin margen no hay más que una columna.
  await tarjeta.getByLabel("Margen").fill("0");
  await hasta(() => document.querySelectorAll('[role="table"][aria-label="La proyección en cada escenario"] [role="columnheader"]').length === 1, "con margen 0 siguen saliendo tres escenarios");
  await revisar("Plan");
});

check("modo privado: P emborrona los importes y el patrón lo quita", async () => {
  await abrir("/");
  // Desenfoque de los importes a la vista: los que llevan .priv (styles.css los emborrona con <html data-private>).
  const borrosos = (si) => [...document.querySelectorAll("main .priv")].filter((e) => e.getClientRects().length).every((e) => (parseFloat(/blur\(([\d.]+)px\)/.exec(getComputedStyle(e).filter)?.[1] ?? "0") >= 5) === si);
  assert((await page.locator("main .priv").count()) > 0, "no hay importes marcados con .priv en el resumen");
  await page.keyboard.press("p");
  await titulo("Crea un patrón"); // sin patrón, la primera vez pide crearlo
  await dibujarPatron();
  await titulo("Repítelo");
  await dibujarPatron();
  await hasta(() => document.documentElement.dataset.private != null, "el modo privado no se pone tras crear el patrón");
  await cerrado();
  await hasta(borrosos, "con el modo privado quedan importes sin emborronar", true);
  await captura("modo-privado");
  await page.keyboard.press("p");
  await titulo("Quitar el modo privado"); // con patrón, quitarlo pide dibujarlo
  await dibujarPatron();
  await hasta(() => document.documentElement.dataset.private == null, "el patrón correcto no quita el modo privado");
  await hasta(borrosos, "al quitar el modo privado siguen importes emborronados", false);
});

// ── Ejecución ──────────────────────────────────────────────────────────────

let navegador, servidor;
let parada = false;
const cerrar = async () => {
  await navegador?.close().catch(() => {});
  await servidor?.close().catch(() => {});
};
// Ctrl-C: no se comprueba nada más, se cierra lo abierto y se sale.
for (const senal of ["SIGINT", "SIGTERM"]) process.on(senal, () => void ((parada = true), cerrar().finally(() => process.exit(130))));

async function main() {
  const elegidos = checks.filter((c) => !SOLO || c.nombre.toLowerCase().includes(SOLO));
  if (!elegidos.length) return console.error(`Ninguna comprobación contiene «${SOLO}». Las hay:\n${checks.map((c) => `  ${c.nombre}`).join("\n")}`), 1;
  const abierto = await abrirNavegador();
  if (!abierto) return 2;
  navegador = abierto.navegador;
  if (!valor("--salida")) rmSync(SALIDA, { recursive: true, force: true });
  mkdirSync(SALIDA, { recursive: true });
  ({ servidor, url: base } = await arrancarVista());
  console.log(`Prueba de pantallas · ${base} · ${abierto.ruta}\n`);

  const contexto = await navegador.newContext({ viewport: { width: ANCHO, height: ALTO }, locale: "es-ES" });
  // Antes de cada carga: almacenamiento limpio y el tema pedido en la URL. `__panel` es el panel que se desplaza.
  await contexto.addInitScript(() => {
    if (location.protocol.startsWith("http")) {
      localStorage.clear();
      localStorage.setItem("numo.theme", new URLSearchParams(location.search).get("tema") ?? "dark");
    }
    window.__panel = () => {
      let el = document.querySelector("main .screen");
      while (el && !/auto|scroll/.test(getComputedStyle(el).overflowY)) el = el.parentElement;
      return el;
    };
  });
  page = await contexto.newPage();
  page.setDefaultTimeout(8000);
  const errores = [];
  const anotar = (texto) => IGNORED.some((re) => re.test(texto)) || errores.push(texto.split("\n")[0].slice(0, 200));
  page.on("console", (m) => m.type() === "error" && anotar(`${m.text()}${m.location().url ? ` (${m.location().url.replace(base, "/")})` : ""}`));
  page.on("pageerror", (e) => anotar(`excepción sin capturar: ${e.message}`));

  const t0 = Date.now();
  const segundos = (desde) => `${((Date.now() - desde) / 1000).toFixed(1).replace(".", ",")} s`;
  const cuenta = { bien: 0, mal: 0, conocido: 0 };
  for (const c of elegidos) {
    const [antes, t] = [errores.length, Date.now()];
    let fallo = await c.fn().then(() => null, (e) => String(e.message).split("\n")[0]);
    if (parada) return 130;
    const consola = errores.slice(antes);
    if (consola.length) fallo = `${fallo ? `${fallo} · ` : ""}${consola.length === 1 ? "error" : `${consola.length} errores`} en la consola: ${consola.slice(0, 3).join(" · ")}`;
    cuenta[!fallo ? "bien" : c.conocido ? "conocido" : "mal"]++;
    // Con fallo, la captura de ese momento: lo que había en pantalla.
    const foto = join(SALIDA, `fallo-${slug(c.nombre)}.png`);
    if (fallo) await page.screenshot({ path: foto, animations: "disabled" }).catch(() => {});
    console.log(fallo ? `${c.conocido ? "! (defecto conocido)" : "✗"} ${c.nombre}: ${fallo}\n    ${foto}` : `✓ ${c.nombre} (${segundos(t)})`);
  }
  console.log(`\n${elegidos.length} comprobaciones en ${segundos(t0)}: ${cuenta.bien} bien, ${cuenta.mal} mal${cuenta.conocido ? `, ${cuenta.conocido} con defecto conocido` : ""}.`);
  console.log(`Capturas: ${SALIDA}`);
  return cuenta.mal ? 1 : 0;
}

const codigo = await main().catch((e) => {
  console.error(`La prueba no ha podido terminar: ${e.stack ?? e}`);
  return 1;
});
await cerrar();
process.exit(codigo);
