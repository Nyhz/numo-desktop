import { useEffect, useMemo, useState } from "react";
import type { Tx } from "../../shared/types.ts";
import type { Change, LoggedTable } from "../data/backend.ts";
import { loadChanges, restoreTx, useApp, useDerived } from "../data/store.ts";
import { describeChange, groupChanges, summarize, whenChanged, type ChangeGroup } from "../lib/history.ts";
import { closeDialog } from "../ui/dialogs.ts";
import { Btn, Dialog, ErrorLine, toast } from "../ui/kit.tsx";

const PAGE = 300;
/** A partir de cuántos cambios guardados de una vez se enseña el resumen en lugar de la lista. */
const FOLD = 6;

/**
 * Historial de cambios: cada alta, edición y borrado, con lo que había antes y
 * lo que hay después. De todo, o de un solo registro. Una operación borrada se
 * puede recuperar, y una editada, devolver a como estaba.
 */
export function HistoryDialog({ table, id, title }: { table?: LoggedTable; id?: string; title?: string }) {
  const d = useDerived();
  const example = useApp((s) => s.demo != null);
  const [list, setList] = useState<Change[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<number>>(new Set());

  const load = (before?: number) =>
    loadChanges({ table, id, before, limit: PAGE })
      .then((rows) => {
        setList((cur) => (before == null ? rows : [...(cur ?? []), ...rows]));
        setMore(rows.length === PAGE);
      })
      .catch((e) => {
        setList((cur) => cur ?? []);
        setError(`No se pudo leer el historial: ${e instanceof Error ? e.message : e}`);
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void load(), [table, id]);

  const groups = useMemo(() => groupChanges(list ?? []), [list]);
  const existing = useMemo(() => new Set(d.state.txs.map((t) => t.id)), [d.state.txs]);

  const bringBack = async (c: Change) => {
    if (!c.before) return;
    const row = c.before as unknown as Tx;
    // La cuenta o el activo de aquella operación pueden haberse eliminado después.
    if (!d.accounts.has(row.accountId) || (row.toAccountId && !d.accounts.has(row.toAccountId))) return toast("La cuenta de esa operación ya no existe: no se puede recuperar sin ella", { tone: "error" });
    if ((row.assetId && !d.assets.has(row.assetId)) || (row.toAssetId && !d.assets.has(row.toAssetId))) return toast("El activo de esa operación ya no existe: no se puede recuperar sin él", { tone: "error" });
    const res = await restoreTx(row);
    if (!res.ok) return toast(res.error, { tone: "error" });
    toast(c.action === "delete" ? "Operación recuperada" : "La operación vuelve a estar como antes de ese cambio");
    void load();
  };

  const entry = (c: Change) => {
    const text = describeChange(c, d);
    const isTx = c.table === "txs" && c.before != null;
    return (
      <div key={c.seq} className="flex items-start gap-3 py-2">
        <div className="min-w-0 flex-1">
          <div>
            <span className="font-[550]">{text.title}</span>
            {text.subject && <span className="text-ink2"> · {text.subject}</span>}
          </div>
          {text.fields.map((f) => (
            <div key={f.label} className="text-[12.5px] text-ink2">
              {f.label}: <span className={f.money ? "priv num" : ""}>{f.was}</span> → <span className={`text-ink ${f.money ? "priv num" : ""}`}>{f.now}</span>
            </div>
          ))}
        </div>
        {isTx && c.action === "delete" && !existing.has(c.id) && (
          <Btn size="sm" onClick={() => void bringBack(c)}>
            Recuperar
          </Btn>
        )}
        {isTx && c.action === "update" && existing.has(c.id) && text.fields.length > 0 && (
          <Btn size="sm" onClick={() => void bringBack(c)} title="Deja la operación como estaba justo antes de este cambio">
            Volver a como estaba
          </Btn>
        )}
      </div>
    );
  };

  const group = (g: ChangeGroup) => {
    const folded = g.changes.length > FOLD && !open.has(g.batch);
    return (
      <section key={`${g.batch}-${g.changes[0]!.seq}`} className="border-t border-line py-2.5 first:border-t-0">
        <div className="text-[12px] text-mute">{whenChanged(g.at)}</div>
        {folded ? (
          <div className="flex items-center gap-3 py-2">
            <span className="min-w-0 flex-1">
              <span className="font-[550]">{g.changes.length} cambios guardados a la vez</span>
              <span className="block text-[12.5px] text-ink2">{summarize(g.changes)}</span>
            </span>
            <Btn size="sm" onClick={() => setOpen(new Set([...open, g.batch]))}>
              Ver uno a uno
            </Btn>
          </div>
        ) : (
          g.changes.map(entry)
        )}
      </section>
    );
  };

  return (
    <Dialog open onClose={closeDialog} title={title ?? "Historial de cambios"} width={680} footer={<Btn onClick={closeDialog}>Cerrar</Btn>}>
      <div className="grid gap-1">
        {list == null ? (
          <div className="py-2 text-mute">Leyendo el historial…</div>
        ) : groups.length === 0 ? (
          <div className="py-2 text-pretty text-ink2">
            {example
              ? "Con la cartera de ejemplo no se guarda nada, así que no hay historial."
              : id
                ? "Este registro no se ha cambiado desde que Numo lleva el historial (versión 0.5)."
                : "Todavía no hay cambios anotados. Numo apunta aquí cada alta, edición y borrado desde la versión 0.5: lo anterior no consta."}
          </div>
        ) : (
          groups.map(group)
        )}
        {more && (
          <div className="pt-2">
            <Btn size="sm" onClick={() => void load(list?.[list.length - 1]?.seq)}>
              Ver cambios más antiguos
            </Btn>
          </div>
        )}
        <ErrorLine text={error} />
      </div>
    </Dialog>
  );
}
