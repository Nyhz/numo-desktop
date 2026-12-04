-- Ejercicios cerrados: el usuario da un año por terminado y Numo guarda las
-- cifras fiscales con las que quedó (`figures`, en JSON). Con ellas avisa si un
-- cambio posterior las altera. El id es `cierre-AAAA`: un año solo se cierra una vez.
CREATE TABLE year_closings (
  id         TEXT PRIMARY KEY,
  year       INTEGER NOT NULL,
  closed_at  TEXT NOT NULL,
  figures    TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

-- Historial de cambios: cada alta, edición y borrado de un registro del usuario,
-- con la fila de antes y la de después en JSON (nombres de columna de su tabla).
-- Lo escriben unos disparadores que el núcleo nativo instala al abrir la base de
-- datos (ver `install_audit`), así que ningún camino de escritura se lo salta.
-- `batch` agrupa lo que se guardó de una vez (una importación, por ejemplo).
CREATE TABLE changes (
  seq    INTEGER PRIMARY KEY AUTOINCREMENT,
  at     TEXT NOT NULL,
  tbl    TEXT NOT NULL,
  id     TEXT NOT NULL,
  action TEXT NOT NULL,
  before TEXT,
  after  TEXT,
  batch  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX changes_record ON changes(tbl, id);
