//! La base de datos: abrirla, ponerla al día y las dos órdenes con las que la
//! interfaz lee y escribe en ella.

use std::{
    fs,
    path::Path,
    sync::Mutex,
};

use rusqlite::{
    params_from_iter,
    types::{Value as SqlValue, ValueRef},
    Connection,
};
use serde::Deserialize;
use serde_json::Value;
use tauri::State;

use crate::{
    backup::{daily_backup, labelled_backup},
    err, CmdResult, Db,
};

/// Migraciones en orden. `PRAGMA user_version` recuerda la última aplicada.
/// Nunca se edita una ya publicada: se añade otra al final.
pub(crate) const MIGRATIONS: &[&str] = &[
    include_str!("../migrations/001_init.sql"),
    include_str!("../migrations/002_plan_inmuebles.sql"),
    include_str!("../migrations/003_sync.sql"),
    include_str!("../migrations/004_sin_cuenta_banco.sql"),
    include_str!("../migrations/005_efectivo_solo_fondo.sql"),
    include_str!("../migrations/006_modelos_720_721.sql"),
    include_str!("../migrations/007_sin_morningstar.sql"),
    include_str!("../migrations/008_pais_de_retencion.sql"),
    include_str!("../migrations/009_cierres_e_historial.sql"),
    include_str!("../migrations/010_un_solo_equipo.sql"),
];

pub(crate) fn to_sql(v: &Value) -> SqlValue {
    match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(i64::from(*b)),
        Value::Number(n) => match n.as_i64() {
            Some(i) => SqlValue::Integer(i),
            None => SqlValue::Real(n.as_f64().unwrap_or(0.0)),
        },
        Value::String(s) => SqlValue::Text(s.clone()),
        other => SqlValue::Text(other.to_string()),
    }
}

pub(crate) fn from_sql(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null | ValueRef::Blob(_) => Value::Null,
        ValueRef::Integer(i) => Value::from(i),
        ValueRef::Real(f) => Value::from(f),
        ValueRef::Text(t) => Value::from(String::from_utf8_lossy(t).into_owned()),
    }
}

pub(crate) fn open(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    // `recursive_triggers`: los borrados en cascada también quedan en el historial.
    conn.execute_batch(
        "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 4000; PRAGMA recursive_triggers = ON;",
    )?;
    Ok(conn)
}

/// Mensaje cuando la base de datos la dejó una versión de Numo posterior a esta.
pub(crate) const NEWER_DB: &str = "Esta base de datos es de una versión de Numo más nueva que esta app. Actualiza Numo y vuelve a abrirla; no se ha tocado nada.";

/// Migraciones que le faltan a la base de datos, o un error si es de una versión posterior.
pub(crate) fn pending_migrations(conn: &Connection) -> Result<usize, String> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(err)?;
    let current = current.max(0) as usize;
    if current > MIGRATIONS.len() {
        return Err(NEWER_DB.into());
    }
    Ok(MIGRATIONS.len() - current)
}

/// Aplica las migraciones que falten. Una base de datos de una versión posterior
/// no se toca: abrirla con un esquema que esta app no conoce la estropearía.
pub(crate) fn migrate(conn: &mut Connection) -> Result<(), String> {
    let pending = pending_migrations(conn)?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(MIGRATIONS.len() - pending) {
        let tx = conn.transaction().map_err(err)?;
        tx.execute_batch(sql).map_err(err)?;
        tx.execute_batch(&format!("PRAGMA user_version = {}", i + 1)).map_err(err)?;
        tx.commit().map_err(err)?;
    }
    Ok(())
}

/// Comprueba que el archivo no está dañado. Tarda poco y se hace en cada apertura:
/// un daño que pasa desapercibido acaba también dentro de las copias.
pub(crate) fn check_health(conn: &Connection) -> Result<(), String> {
    let found: String = conn.query_row("PRAGMA quick_check", [], |r| r.get(0)).map_err(err)?;
    if found == "ok" {
        return Ok(());
    }
    Err(format!("La base de datos está dañada ({found}). No se ha tocado nada: restaura una copia."))
}

/// Tablas con registros del usuario cuyos cambios quedan en el historial.
pub(crate) const LOGGED: &[&str] = &[
    "accounts",
    "assets",
    "txs",
    "goals",
    "properties",
    "mortgages",
    "mortgage_events",
    "property_valuations",
    "foreign_filings",
    "year_closings",
];

/// Instala los disparadores que escriben el historial de cambios (tabla `changes`).
/// Son temporales, de esta conexión, y se generan con las columnas que tiene cada
/// tabla hoy: una migración que añade una columna no tiene que acordarse de ellos.
/// Un guardado que deja la fila igual no anota nada.
pub(crate) fn install_audit(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS audit_ctx (batch INTEGER NOT NULL);
         DELETE FROM audit_ctx;
         INSERT INTO audit_ctx SELECT COALESCE(MAX(batch), 0) FROM changes;",
    )?;
    for table in LOGGED {
        let cols: Vec<String> = conn
            .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))?
            .query_map([], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        if cols.is_empty() {
            continue;
        }
        let row = |side: &str| format!("json_object({})", cols.iter().map(|c| format!("'{c}', {side}.\"{c}\"")).collect::<Vec<_>>().join(", "));
        let log = |action: &str, id: &str, before: &str, after: &str| {
            format!(
                "INSERT INTO changes (at, tbl, id, action, before, after, batch)
                 SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), '{table}', {id}, '{action}', {before}, {after}, batch FROM audit_ctx;"
            )
        };
        let (old, new) = (row("OLD"), row("NEW"));
        conn.execute_batch(&format!(
            "DROP TRIGGER IF EXISTS temp.audit_{table}_i; DROP TRIGGER IF EXISTS temp.audit_{table}_u; DROP TRIGGER IF EXISTS temp.audit_{table}_d;
             CREATE TEMP TRIGGER audit_{table}_i AFTER INSERT ON main.{table} BEGIN {} END;
             CREATE TEMP TRIGGER audit_{table}_u AFTER UPDATE ON main.{table} WHEN {old} IS NOT {new} BEGIN {} END;
             CREATE TEMP TRIGGER audit_{table}_d AFTER DELETE ON main.{table} BEGIN {} END;",
            log("insert", "NEW.id", "NULL", &new),
            log("update", "NEW.id", &old, &new),
            log("delete", "OLD.id", &old, "NULL"),
        ))?;
    }
    Ok(())
}

/// La app se llamó de otra manera hasta la 0.3 y guardaba sus datos en otra
/// carpeta. Solo se usan para traerlos aquí una vez; la carpeta antigua no se borra.
pub(crate) const LEGACY_DIR: &str = "app.caudal.desktop";

pub(crate) const LEGACY_DB: &str = "caudal.db";

/// Primera apertura tras el cambio de nombre: si aquí aún no hay base de datos
/// y la versión anterior dejó la suya, se copia entera (VACUUM INTO incluye lo
/// que estuviera pendiente de consolidar). Un fallo no impide abrir la app.
pub(crate) fn adopt_legacy_data(dir: &Path) {
    let target = dir.join("numo.db");
    let Some(old) = dir.parent().map(|p| p.join(LEGACY_DIR).join(LEGACY_DB)) else {
        return;
    };
    if target.exists() || !old.exists() {
        return;
    }
    let run = || -> Result<(), String> {
        fs::create_dir_all(dir).map_err(err)?;
        let conn = open(&old).map_err(err)?;
        conn.execute("VACUUM INTO ?1", [target.to_string_lossy().as_ref()]).map_err(err)?;
        Ok(())
    };
    if let Err(e) = run() {
        eprintln!("[numo] no se pudieron traer los datos de la versión anterior: {e}");
        let _ = fs::remove_file(&target);
    }
}

pub(crate) fn init_db(dir: &Path) -> Result<Db, String> {
    fs::create_dir_all(dir).map_err(err)?;
    let path = dir.join("numo.db");
    let existed = path.exists();
    let mut conn = open(&path).map_err(err)?;
    if existed {
        // Antes de nada: ni copia ni migración sobre un archivo dañado o de una versión posterior.
        let pending = pending_migrations(&conn)?;
        check_health(&conn)?;
        daily_backup(&conn, &path);
        // Una versión nueva de la app cambia el esquema: queda una copia de cómo estaba.
        if pending > 0 {
            if let Err(e) = labelled_backup(&conn, &path, "antes-de-actualizar") {
                eprintln!("[numo] no se pudo guardar la copia previa a la actualización: {e}");
            }
        }
    }
    migrate(&mut conn)?;
    install_audit(&conn).map_err(err)?;
    Ok(Db {
        conn: Mutex::new(conn),
        path,
    })
}

/// Consulta de lectura. Devuelve cada fila como lista de valores en el orden del SELECT.
#[tauri::command]
pub(crate) fn db_query(db: State<'_, Db>, sql: String, params: Vec<Value>) -> CmdResult<Vec<Vec<Value>>> {
    let conn = db.conn.lock().map_err(err)?;
    let mut stmt = conn.prepare_cached(&sql).map_err(err)?;
    let cols = stmt.column_count();
    let mut rows = stmt
        .query(params_from_iter(params.iter().map(to_sql)))
        .map_err(err)?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(err)? {
        let mut cells = Vec::with_capacity(cols);
        for i in 0..cols {
            cells.push(from_sql(row.get_ref(i).map_err(err)?));
        }
        out.push(cells);
    }
    Ok(out)
}

#[derive(Deserialize)]
pub(crate) struct Statement {
    pub(crate) sql: String,
    /// Parámetros de una única ejecución.
    #[serde(default)]
    pub(crate) params: Vec<Value>,
    /// Si viene, la sentencia se ejecuta una vez por cada fila de parámetros.
    #[serde(default)]
    pub(crate) many: Option<Vec<Vec<Value>>>,
}

pub(crate) fn run_batch(conn: &mut Connection, statements: &[Statement]) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    // Lo que se guarda de una vez comparte número en el historial, con su origen.
    tx.execute("UPDATE audit_ctx SET batch = batch + 1", [])?;
    for s in statements {
        let mut stmt = tx.prepare_cached(&s.sql)?;
        match &s.many {
            Some(rows) => {
                for row in rows {
                    stmt.execute(params_from_iter(row.iter().map(to_sql)))?;
                }
            }
            None => {
                stmt.execute(params_from_iter(s.params.iter().map(to_sql)))?;
            }
        }
    }
    tx.commit()
}

/// Escrituras en una sola transacción: o se aplican todas o ninguna.
#[tauri::command]
pub(crate) fn db_batch(db: State<'_, Db>, statements: Vec<Statement>) -> CmdResult<()> {
    let mut conn = db.conn.lock().map_err(err)?;
    run_batch(&mut conn, &statements).map_err(err)
}
