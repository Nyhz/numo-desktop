import { chooseCloudFolder } from "../data/store.ts";
import { dateShort } from "../lib/format.ts";
import { toast } from "../ui/kit.tsx";

/** Elige la carpeta de la nube y cuenta cómo ha ido. Lo usan Ajustes y el aviso de que la carpeta no aparece. */
export async function pickCloudFolder(): Promise<void> {
  const res = await chooseCloudFolder();
  if (!res.ok) return void toast(res.error, { tone: "error" });
  if (!res.value) return;
  toast(res.value.restored ? `Datos recuperados de la copia del ${dateShort(res.value.restored.slice(5, 15))}. Desde ahora Numo se usa en este equipo.` : "Carpeta lista: la copia de Numo se guarda ahí y se renueva con cada cambio");
}
