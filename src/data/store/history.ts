// Historial de cambios: lo escribe la base de datos (ver `install_audit` en el
// núcleo nativo); aquí solo se lee.

import type { Change, ChangeQuery } from "../backend.ts";
import { backend, s } from "./core.ts";

/** Cambios guardados, del más reciente al más antiguo. Con la cartera de ejemplo no hay: nada se guarda. */
export const loadChanges = (query: ChangeQuery = {}): Promise<Change[]> => (s.demo ? Promise.resolve([]) : backend.changes(query));
