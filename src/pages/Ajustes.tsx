import { Moon, Sun } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { txsToCsv } from "../../shared/csv.ts";
import { todayIso } from "../../shared/dates.ts";
import { fxHealth } from "../../shared/engine/health.ts";
import { ACCENTS, useAccent, useTheme } from "../App.tsx";
import { backend, backupProblem, checkUpdate, chooseCloudFolder, cloudFolder, connectionStatus, installUpdate, isExample, refreshBackups, saveSecret, setDemo, stopCloud, sync, type Service, useApp } from "../data/store.ts";
import { saveText } from "../lib/export.ts";
import { ago, dateBrief, dateShort, num } from "../lib/format.ts";
import { openDialog } from "../ui/dialogs.ts";
import { usePattern } from "../ui/privacy.ts";
import { Btn, toast } from "../ui/kit.tsx";

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card">
      <div className="wide px-5 py-4 font-semibold">{title}</div>
      {children}
    </section>
  );
}

/** El patrón que pide quitar el modo privado. */
function PatternRow() {
  const { set, until } = usePattern();
  return (
    <Row
      title="Patrón para quitar el modo privado"
      action={
        set ? (
          <div className="flex shrink-0 gap-2">
            <Btn onClick={() => openDialog({ kind: "pattern", mode: "change" })}>Cambiar</Btn>
            <Btn onClick={() => openDialog({ kind: "pattern", mode: "remove" })}>Borrar</Btn>
          </div>
        ) : (
          <Btn variant="cta" onClick={() => openDialog({ kind: "pattern", mode: "create" })}>
            Crear patrón
          </Btn>
        )
      }
    >
      {set
        ? until
          ? "Bloqueado tras tres fallos: el modo privado se quitará solo y el patrón se borrará pasadas 24 horas."
          : "Ponerlo no lo pide; quitarlo, sí. Cambiarlo o borrarlo pide el patrón actual. Tras tres fallos seguidos, se quita solo a las 24 horas."
        : "Sin patrón, cualquiera puede quitar el modo privado con un clic. Se pide al ponerlo por primera vez."}
    </Row>
  );
}

function Row({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center gap-6 border-t border-line px-5 py-4">
      <div className="min-w-0 flex-1">
        <div className="font-[550]">{title}</div>
        <div className="mt-[3px] text-[12.5px] text-pretty text-ink2">{children}</div>
      </div>
      {action}
    </div>
  );
}

/** De cuándo es la última copia diaria en este equipo y en la carpeta de la nube, y si algo falla. */
function BackupState() {
  const backups = useApp((s) => s.backups);
  const today = todayIso();
  // Al abrir Ajustes se hace la copia de hoy si falta y se vuelve a mirar cómo están.
  useEffect(() => void refreshBackups(true), []);
  if (!backups) return null;
  const problem = backupProblem(backups);
  const line = (last: string | null, count: number) => (last ? `última del ${dateBrief(last, today)} · ${count} ${count === 1 ? "guardada" : "guardadas"}` : "todavía ninguna");
  return (
    <span className="mt-1.5 block">
      <span className="block">
        <span className="font-medium text-ink">En este equipo:</span> {line(backups.localLast, backups.localCount)}
      </span>
      <span className="block">
        <span className="font-medium text-ink">En tu carpeta de la nube:</span>{" "}
        {backups.cloudDir ? line(backups.cloudLast, backups.cloudCount) : "no hay carpeta. Elige una en «Copia en la nube» y tendrás tus datos a salvo fuera de este ordenador."}
      </span>
      {problem && <span className="mt-1 block font-medium text-down">{problem}</span>}
    </span>
  );
}

/** Clave de un servicio de datos: se comprueba al guardarla y no vuelve a mostrarse. */
function Connection({ service, title, children, placeholder }: { service: Service; title: string; children: ReactNode; placeholder: string }) {
  const connected = useApp((s) => !!s.loaded.meta[`connected:${service}`]);
  const example = useApp((s) => isExample(s));
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; bad?: boolean } | null>(null);

  // Al abrir Ajustes se pregunta al servicio si la clave guardada sigue valiendo.
  useEffect(() => {
    if (!connected || example) return;
    let alive = true;
    void connectionStatus(service).then((r) => alive && setStatus(r.ok ? { text: r.value } : { text: r.error, bad: true }));
    return () => {
      alive = false;
    };
  }, [connected, example, service]);

  const save = async (next: string) => {
    setBusy(true);
    const res = await saveSecret(service, next);
    setBusy(false);
    setValue("");
    if (!res.ok) return setStatus({ text: res.error, bad: true });
    setStatus(next ? { text: res.value } : null);
    toast(next ? `${title}: conectado` : `${title}: clave quitada`);
  };

  return (
    <Row
      title={title}
      action={
        connected ? (
          <Btn onClick={() => void save("")} disabled={busy}>
            Quitar clave
          </Btn>
        ) : (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (value.trim()) void save(value);
            }}
          >
            <input className="field w-64" type="password" autoComplete="off" placeholder={placeholder} value={value} disabled={example || busy} onChange={(e) => setValue(e.target.value)} />
            <Btn type="submit" disabled={example || busy || !value.trim()}>
              {busy ? "Comprobando…" : "Conectar"}
            </Btn>
          </form>
        )
      }
    >
      {children}
      {status && <span className={`mt-1 block font-medium ${status.bad ? "text-down" : "text-ink"}`}>{status.text}</span>}
    </Row>
  );
}

/** La carpeta de la nube: dónde queda la copia con la que seguir en otro equipo. */
function Cloud() {
  const example = useApp((s) => isExample(s));
  const dir = useApp((s) => cloudFolder(s));
  const backups = useApp((s) => s.backups);
  const [busy, setBusy] = useState(false);
  const today = todayIso();

  const choose = async () => {
    setBusy(true);
    const res = await chooseCloudFolder();
    setBusy(false);
    if (!res.ok) return toast(res.error, { tone: "error" });
    if (!res.value) return;
    toast(res.value.restored ? `Datos recuperados de la copia del ${dateShort(res.value.restored.slice(5, 15))}. Desde ahora Numo se usa en este equipo.` : "Carpeta lista: la copia de Numo se guarda ahí y se renueva con cada cambio");
  };
  const stop = async () => {
    const res = await stopCloud();
    toast(res.ok ? "Este equipo ya no guarda copias en la nube" : res.error, res.ok ? {} : { tone: "error" });
  };

  if (!dir) {
    return (
      <Row
        title="Carpeta de la nube"
        action={
          <Btn onClick={() => void choose()} disabled={example || busy}>
            Elegir carpeta…
          </Btn>
        }
      >
        Elige una carpeta de un servicio de nube (Proton Drive, iCloud, OneDrive, Dropbox…). Numo crea dentro una carpeta «numo-app» y deja en ella una copia de la base de datos, que renueva poco
        después de cada cambio, y el informe de cada ejercicio cerrado. Con esa carpeta basta para seguir en otro ordenador si cambias de equipo o este se pierde.
      </Row>
    );
  }
  const owner = backups?.cloudOwner;
  return (
    <>
      <Row
        title="Carpeta de la nube"
        action={
          <div className="flex gap-2">
            <Btn onClick={() => void choose()} disabled={busy}>
              Cambiar…
            </Btn>
            <Btn onClick={() => void stop()} disabled={busy}>
              Dejar de copiar
            </Btn>
          </div>
        }
      >
        <span className="selectable block break-all">{dir}</span>
        {owner ? (
          <span className="mt-1.5 flex flex-wrap items-center gap-2.5">
            <span className="font-medium text-acc">
              Numo se usa ahora en «{owner.name}» (desde el {dateBrief(owner.since, today)}): este equipo no guarda copias aquí.
            </span>
            <Btn size="sm" onClick={() => openDialog({ kind: "takeover" })}>
              Seguir en este equipo…
            </Btn>
          </span>
        ) : backups?.cloudError ? (
          <span className="mt-1 block font-medium text-down">{backups.cloudError}</span>
        ) : (
          <span className="mt-1 block">{backups?.cloudLast ? `Copia al día: la última es del ${dateBrief(backups.cloudLast, today)}.` : "Todavía no hay ninguna copia: se hará en cuanto registres algo."}</span>
        )}
      </Row>
      <div className="border-t border-line px-5 py-3 text-[12px] text-pretty text-mute">
        Numo se usa en un solo equipo a la vez. La copia de la nube se renueva poco después de cada cambio y al cerrar la app. Para cambiar de ordenador, instala Numo en el nuevo, pulsa «Ya usaba
        Numo: recuperar mis datos» y elige esta carpeta: desde ese momento es él quien la usa. Marca la carpeta como «disponible sin conexión» en tu servicio de nube. Las copias llevan la clave de
        Conexiones.
      </div>
    </>
  );
}

/** Qué versión es esta, si hay una más nueva y los botones para buscarla e instalarla. */
function Version() {
  const version = useApp((s) => s.info?.version ?? "");
  const update = useApp((s) => s.update);
  const busy = update.status === "installing";
  const found = update.version && (update.status === "available" || busy || update.status === "error");
  return (
    <Row
      title={`Numo ${version}`}
      action={
        <div className="flex gap-2">
          {found && (
            <Btn variant="cta" onClick={() => void installUpdate()} disabled={busy}>
              {busy ? `Descargando… ${update.progress} %` : `Actualizar a la ${update.version}`}
            </Btn>
          )}
          <Btn onClick={() => void checkUpdate(true)} disabled={!backend.native || busy || update.status === "checking"}>
            {update.status === "checking" ? "Buscando…" : "Buscar actualizaciones"}
          </Btn>
        </div>
      }
    >
      {found ? (
        <span className="font-medium text-ink">Hay una versión nueva: la {update.version}. Se descarga, se instala y la app se reinicia sola; tus datos se conservan.</span>
      ) : update.status === "current" ? (
        `Tienes la última versión. Comprobado ${ago(update.checkedAt)}.`
      ) : (
        "La app busca versiones nuevas al abrirse y te avisa con un aviso arriba; instalarlas es siempre decisión tuya."
      )}
      {update.status === "error" && <span className="mt-1 block font-medium text-down">{update.error}</span>}
      <button type="button" className="mt-1 block text-mute underline decoration-line2 underline-offset-2 hover:text-ink" onClick={() => void backend.openReleases()}>
        Ver las versiones y sus novedades
      </button>
    </Row>
  );
}

export function Ajustes() {
  const info = useApp((s) => s.info);
  const state = useApp((s) => (s.demo ?? s.loaded).state);
  const real = useApp((s) => s.loaded.state);
  const demo = useApp((s) => s.demo != null);
  const example = useApp((s) => isExample(s));
  const syncing = useApp((s) => s.syncing);
  const [light, flipTheme] = useTheme();
  const [accent, setAccent] = useAccent();
  const auto = state.assets.filter((a) => a.priceSource !== "manual").length;
  const today = todayIso();
  const currencies = [...new Set([...state.assets, ...state.accounts].map((a) => a.currency))]
    .filter((c) => c !== "EUR")
    .sort()
    .map((c) => ({ currency: c, ...fxHealth(state.fx[c], today) }));

  const backup = async () => {
    try {
      const path = await backend.exportBackup(`numo-copia-${todayIso()}.db`);
      if (path) toast("Copia guardada");
    } catch (e) {
      toast(`No se pudo guardar la copia: ${e instanceof Error ? e.message : e}`, { tone: "error" });
    }
  };
  const exportAll = async () => {
    const path = await saveText(`numo-operaciones-${todayIso()}.csv`, txsToCsv(state));
    if (path) toast(`${state.txs.length} operaciones exportadas`);
  };

  return (
    <div className="screen flex max-w-[780px] flex-col gap-5">
      <Group title="Tus datos">
        <Row
          title="Copia de seguridad"
          action={
            <div className="flex flex-wrap justify-end gap-2">
              <Btn onClick={backup} disabled={!backend.native}>
                Guardar una copia…
              </Btn>
              <Btn onClick={() => openDialog({ kind: "restore" })} disabled={example}>
                Restaurar…
              </Btn>
            </div>
          }
        >
          Tus datos viven en un único archivo en este ordenador (no es una copia: es la base de datos de la app). Numo guarda una copia al día en la carpeta «copias» que hay a su lado y, si tienes
          carpeta en la nube, otra allí: las de las dos últimas semanas, la última de cada mes del último año y la última de cada año, para siempre. La copia que guardas tú a mano no lleva la clave
          de Indexa Capital.
          <BackupState />
          <div className="selectable mt-1 text-[12px] break-all text-mute">Base de datos: {info?.dbPath}</div>
        </Row>
        <Row title="Historial de cambios" action={<Btn onClick={() => openDialog({ kind: "history" })}>Ver el historial</Btn>}>
          Cada alta, edición y borrado queda anotado con lo que había antes y lo que hay después. Una operación borrada o cambiada por error se recupera desde ahí.
        </Row>
        <Row
          title="Exportar todas las operaciones"
          action={
            <Btn onClick={exportAll} disabled={!state.txs.length}>
              Exportar CSV
            </Btn>
          }
        >
          Un CSV legible con todo el libro de operaciones, para abrirlo en una hoja de cálculo o guardarlo aparte.
        </Row>
      </Group>

      <Group title="Precios y tipos de cambio">
        <Row
          title="Actualización"
          action={
            <Btn onClick={() => void sync(true)} disabled={syncing || example}>
              {syncing ? "Actualizando…" : "Actualizar ahora"}
            </Btn>
          }
        >
          {example
            ? "La cartera de ejemplo usa precios inventados y no se actualiza."
            : `Se actualizan solos al abrir la app si han pasado más de 6 horas. ${auto} de ${state.assets.length} activos tienen precio automático. Última descarga: ${ago(real.lastSync)}. El estado de cada activo está en Activos.`}
        </Row>
        {currencies.length > 0 && (
          <Row title="Tipos de cambio">
            Los de referencia del BCE, un valor por día hábil. Con ellos se pasa a euros, día a día, lo que tienes en otra divisa; el cambio de cada operación es el que tú guardas con ella.
            <span className="mt-1.5 block">
              {currencies.map((c, i) => (
                <span key={c.currency} className="whitespace-nowrap">
                  {i > 0 && " · "}
                  <span className="font-medium text-ink">{c.currency}</span> {c.rate == null ? "sin datos" : num(c.rate, 4, 4)}
                  {c.date && ` (${dateBrief(c.date, today)})`}
                  {c.late && <span className="font-medium text-acc"> atrasado</span>}
                </span>
              ))}
            </span>
          </Row>
        )}
      </Group>

      <Group title="Conexiones">
        <Connection service="indexa" title="Indexa Capital" placeholder="Token de solo lectura">
          Valor de tu plan o de tus fondos, directamente de la gestora. De su respuesta solo se guarda el precio y la fecha.
        </Connection>
        <div className="border-t border-line px-5 py-3 text-[12px] text-pretty text-mute">
          El token se guarda en tu base de datos, en este ordenador, y solo viaja a Indexa. Va incluido en las copias automáticas (las de este equipo y las de tu carpeta de la nube), para que un
          ordenador nuevo no tenga que volver a pedírtelo, pero no en la que guardas a mano con «Guardar una copia…».
        </div>
      </Group>

      <Group title="Copia en la nube">
        <Cloud />
      </Group>

      <Group title="Versión">
        <Version />
      </Group>

      <Group title="Modo privado">
        <PatternRow />
      </Group>

      <Group title="Apariencia">
        <Row
          title="Tema"
          action={
            <Btn onClick={flipTheme} className="!gap-[7px]">
              {light ? <Moon size={14} /> : <Sun size={14} />}
              {light ? "Cambiar a oscuro" : "Cambiar a claro"}
            </Btn>
          }
        >
          Claro u oscuro; también desde el pie del menú lateral.
        </Row>
        <Row
          title="Color de acento"
          action={
            <div role="radiogroup" aria-label="Color de acento" className="flex gap-1.5">
              {ACCENTS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={accent === id}
                  aria-label={label}
                  title={label}
                  data-accent={id}
                  onClick={() => setAccent(id)}
                  className={`grid size-7 place-items-center rounded-full transition-transform active:scale-90 ${accent === id ? "shadow-[0_0_0_2px_var(--card),0_0_0_3.5px_var(--ink)]" : "hover:scale-110"}`}
                  style={{ background: id === "ambar" ? "#e3b15b" : "var(--accent)" }}
                />
              ))}
            </div>
          }
        >
          El color de los botones principales, las líneas de los gráficos y lo que está seleccionado. No hay verde ni rojo: aquí significan ganancia y pérdida.
        </Row>
      </Group>

      <Group title="Atajos de teclado">
        <div className="grid gap-x-8 gap-y-2 border-t border-line px-5 py-4 text-[12.5px] text-ink2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" }}>
          {(
            [
              ["N", "Registrar una operación"],
              ["P", "Poner o quitar el modo privado"],
              ["Esc", "Cerrar un diálogo o una lista"],
            ] as const
          ).map(([key, what]) => (
            <span key={key} className="flex items-center gap-2.5">
              <kbd className="grid h-6 min-w-6 place-items-center rounded-md border border-line2 bg-wash px-1.5 font-sans text-[11.5px] font-semibold text-ink">{key}</kbd>
              {what}
            </span>
          ))}
        </div>
      </Group>

      <Group title="Cartera de ejemplo">
        <Row title={demo ? "Estás viendo la cartera de ejemplo" : "Probar con datos inventados"} action={backend.native ? <Btn onClick={() => setDemo(!demo)}>{demo ? "Volver a mis datos" : "Ver la cartera de ejemplo"}</Btn> : undefined}>
          Una cartera ficticia para explorar la app. Mientras está activa no se guarda nada y tus datos no se tocan.
        </Row>
      </Group>

      <p className="m-0 px-1 text-[12px] text-pretty text-mute">
        Numo {info?.version}. Sin cuentas de usuario ni servidores propios: la app solo se conecta a las fuentes de precios (Deutsche Börse, BME, Nasdaq, fundinfo y Binance, con Yahoo Finance y Financial Times de respaldo), al BCE, a GitHub para saber si hay una versión nueva y, si pones tu token, a Indexa Capital. A las fuentes de precios solo envía símbolos y divisas.
      </p>
    </div>
  );
}
