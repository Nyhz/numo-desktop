import { useState } from "react";
import { takeOver, useApp } from "../data/store.ts";
import { dateShort } from "../lib/format.ts";
import { closeDialog } from "../ui/dialogs.ts";
import { Btn, Dialog, ErrorLine, toast } from "../ui/kit.tsx";

/**
 * Numo se usa en un solo equipo a la vez. Si la carpeta de la nube dice que ese
 * equipo es otro, este no sube copias (sus datos pueden estar atrasados y las
 * pisaría) hasta que el usuario diga con cuáles sigue.
 */
export function TakeoverDialog() {
  const backups = useApp((s) => s.backups);
  const [busy, setBusy] = useState<"restore" | "keep" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const owner = backups?.cloudOwner;
  if (!owner) return null;

  const run = async (restore: boolean) => {
    setBusy(restore ? "restore" : "keep");
    setError(null);
    const res = await takeOver(restore);
    setBusy(null);
    if (!res.ok) return setError(res.error);
    // Al traer la copia la app se vuelve a abrir sola; al quedarse con lo de aquí, basta con avisar.
    if (!restore) {
      toast("Desde ahora Numo se usa en este equipo");
      closeDialog();
    }
  };

  return (
    <Dialog
      open
      onClose={closeDialog}
      title="Numo se está usando en otro equipo"
      width={560}
      footer={
        <>
          <Btn variant="ghost" onClick={closeDialog} disabled={!!busy}>
            Ahora no
          </Btn>
          <div className="flex-1" />
          <Btn variant="cta" onClick={() => void run(true)} disabled={!!busy || !backups.cloudLast}>
            {busy === "restore" ? "Trayendo la copia…" : "Traer la última copia y seguir aquí"}
          </Btn>
        </>
      }
    >
      <div className="grid gap-3.5 text-pretty">
        <p className="text-ink2">
          Tu carpeta de la nube la usa <span className="font-[550] text-ink">«{owner.name}»</span> desde el {dateShort(owner.since)}. Numo se lleva en un solo equipo a la vez, así que los datos de
          este pueden estar atrasados y, mientras tanto, <span className="text-ink">aquí no se guardan copias en la nube</span>.
        </p>
        <p className="text-ink2">
          {backups.cloudLast ? (
            <>
              Lo normal, si has vuelto a este ordenador para quedarte: traer la copia más reciente de la nube, del <span className="font-[550] text-ink">{dateShort(backups.cloudLast)}</span>. Lo que hay ahora
              aquí queda guardado como copia «antes de restaurar», por si acaso.
            </>
          ) : (
            "En la carpeta todavía no hay ninguna copia que traer: puede que tu servicio de nube no haya terminado de bajarla."
          )}
        </p>
        {confirming ? (
          <div className="rounded-xl bg-wash px-3.5 py-3">
            <p>
              Los datos de este equipo pasarán a ser los buenos y sus copias sustituirán a las de «{owner.name}» de aquí en adelante. La copia de hoy de «{owner.name}» no se borra: se aparta con otro
              nombre.
            </p>
            <div className="mt-2.5 flex gap-2">
              <Btn variant="danger" onClick={() => void run(false)} disabled={!!busy}>
                {busy === "keep" ? "Guardando…" : "Sí, seguir con los datos de este equipo"}
              </Btn>
              <Btn onClick={() => setConfirming(false)} disabled={!!busy}>
                No
              </Btn>
            </div>
          </div>
        ) : (
          <p className="text-[12.5px] text-mute">
            ¿«{owner.name}» ya no existe y lo último que registraste está aquí?{" "}
            <button type="button" className="underline decoration-line2 underline-offset-2 hover:text-ink" onClick={() => setConfirming(true)}>
              Seguir con los datos de este equipo
            </button>
          </p>
        )}
        <ErrorLine text={error} />
      </div>
    </Dialog>
  );
}
