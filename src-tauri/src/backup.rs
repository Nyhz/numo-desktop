//! Copias de seguridad: la diaria de este equipo, la de la carpeta de la nube
//! (que se renueva tras cada cambio), las que se hacen antes de algo delicado,
//! la que guarda el usuario y restaurar cualquiera de ellas.

use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::{
    cloud::{claim, cloud_root, device_id, missing, owner, write_readme, Owner, CLOUD_COPIES},
    db::{install_audit, migrate, open, MIGRATIONS},
    err,
    net::SECRET_PREFIX,
    CmdResult, Db, StartupError,
};

// Qué copias diarias se conservan, aquí y en la nube: las de las dos últimas
// semanas, la última de cada uno de los doce últimos meses y la última de cada
// año, para siempre. Un error que tarde en verse sigue teniendo una copia anterior.
/// Copias diarias más recientes que se conservan.
pub(crate) const DAILY_KEPT: usize = 14;
/// Meses de los que se conserva la última copia.
pub(crate) const MONTHLY_KEPT: usize = 12;
/// Copias que se conservan de cada clase de las otras (antes de actualizar, antes de restaurar…).
pub(crate) const LABELLED_KEPT: usize = 10;

/// Días desde 1970-01-01 → (año, mes, día). Algoritmo civil de Howard Hinnant.
pub(crate) fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

pub(crate) fn today_utc() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let (y, m, d) = civil_from_days(secs.div_euclid(86_400));
    format!("{y:04}-{m:02}-{d:02}")
}

/// Carpeta `copias` que hay junto a la base de datos.
fn local_copies(db_path: &Path) -> Option<PathBuf> {
    db_path.parent().map(|p| p.join("copias"))
}

/// Una copia recién escrita se abre y se comprueba: una copia dañada es peor que no tenerla.
fn verify_copy(path: &Path) -> Result<(), String> {
    let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
    let found: String = conn.query_row("PRAGMA quick_check", [], |r| r.get(0)).map_err(err)?;
    if found == "ok" { Ok(()) } else { Err(format!("la copia no supera la comprobación ({found})")) }
}

/// Copia diaria junto a la base de datos, antes de aplicar migraciones. Un fallo
/// aquí no debe impedir abrir la app: queda anotado y se enseña en Ajustes.
pub(crate) fn daily_backup(conn: &Connection, db_path: &Path) {
    let Some(dir) = local_copies(db_path) else {
        return;
    };
    let run = || -> Result<(), String> {
        fs::create_dir_all(&dir).map_err(err)?;
        let file = dir.join(format!("numo-{}.db", today_utc()));
        if file.exists() {
            return Ok(());
        }
        conn.execute("VACUUM INTO ?1", [file.to_string_lossy().as_ref()])
            .map_err(err)?;
        if let Err(e) = verify_copy(&file) {
            let _ = fs::remove_file(&file);
            return Err(e);
        }
        prune_backups(&dir);
        Ok(())
    };
    let local = run();
    if let Err(e) = &local {
        eprintln!("[numo] no se pudo crear la copia diaria: {e}");
    }
    *LOCAL_ERROR.lock().unwrap_or_else(|e| e.into_inner()) = local.err();
}

/// Por qué falló la última copia diaria en este equipo, si falló.
static LOCAL_ERROR: Mutex<Option<String>> = Mutex::new(None);
/// Por qué falló la última réplica en la nube, si falló.
static CLOUD_ERROR: Mutex<Option<String>> = Mutex::new(None);

/// true si en la base de datos no hay nada del usuario: un equipo recién instalado.
fn is_blank(conn: &Connection) -> bool {
    let count = |table: &str| conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get::<_, i64>(0)).unwrap_or(0);
    ["accounts", "assets", "goals", "properties"].iter().all(|t| count(t) == 0)
}

/// Hasta dónde llega lo que hay en la base de datos: el último cambio anotado en el historial.
fn last_change(conn: &Connection) -> i64 {
    conn.query_row("SELECT COALESCE(MAX(seq), 0) FROM changes", [], |r| r.get(0)).unwrap_or(0)
}

/// El equipo que usa la carpeta de la nube, si no es este.
pub(crate) fn other_owner(conn: &Connection) -> Option<Owner> {
    let root = cloud_root(conn)?;
    let other = owner(&root).ok()??;
    (device_id(conn).ok()? != other.id).then_some(other)
}

/// Deja en la carpeta de la nube la copia de hoy con lo que hay ahora mismo, si
/// falta o ha cambiado algo desde la última (`force`: aunque no).
///
/// No hace nada si este equipo no tiene carpeta, si está vacío o si la carpeta la
/// usa otro equipo (ver cloud.rs). La copia viaja sin lo que es de este equipo
/// (`cloud:`: su identificador y dónde tiene la carpeta) y con las claves, para
/// que baste con ella para rehacer la app entera.
pub(crate) fn cloud_sync(conn: &Connection, db_path: &Path, force: bool) -> Result<(), String> {
    let (Some(root), Some(local)) = (cloud_root(conn), local_copies(db_path)) else {
        return Ok(());
    };
    if !root.is_dir() {
        return Err(missing(&root));
    }
    if is_blank(conn) {
        return Ok(());
    }
    let me = device_id(conn)?;
    match owner(&root)? {
        Some(other) if other.id != me => return Ok(()),
        Some(_) => {}
        None => claim(&root, &me)?,
    }
    let dir = root.join(CLOUD_COPIES);
    let name = format!("numo-{}.db", today_utc());
    let target = dir.join(&name);
    // Qué copia hay ya arriba: el día y el último cambio que llevaba.
    let mark = format!("{name}:{}", last_change(conn));
    let done: Option<String> = conn.query_row("SELECT value FROM meta WHERE key = 'cloud:copied'", [], |r| r.get(0)).ok();
    if !force && target.exists() && done.as_deref() == Some(mark.as_str()) {
        return Ok(());
    }
    fs::create_dir_all(&dir).map_err(err)?;
    fs::create_dir_all(&local).map_err(err)?;
    // Se prepara aquí y se sube ya terminada: el cliente de la nube nunca ve una copia a medias.
    let staging = local.join(".para-la-nube.db");
    let tmp = dir.join(format!(".{name}.tmp"));
    let _ = fs::remove_file(&staging);
    let run = || -> Result<(), String> {
        conn.execute("VACUUM INTO ?1", [staging.to_string_lossy().as_ref()]).map_err(err)?;
        let strip = || -> rusqlite::Result<()> {
            let copy = Connection::open(&staging)?;
            copy.execute_batch("PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON;")?;
            copy.execute("DELETE FROM meta WHERE key LIKE 'cloud:%'", [])?;
            copy.execute_batch("VACUUM;")
        };
        strip().map_err(err)?;
        verify_copy(&staging)?;
        fs::copy(&staging, &tmp).map_err(err)?;
        if fs::metadata(&tmp).map_err(err)?.len() != fs::metadata(&staging).map_err(err)?.len() {
            return Err("la copia no ha llegado entera a la carpeta".into());
        }
        fs::rename(&tmp, &target).map_err(err)
    };
    let result = run();
    let _ = fs::remove_file(&staging);
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
        return result;
    }
    prune_backups(&dir);
    write_readme(&root);
    conn.execute("INSERT INTO meta (key, value) VALUES ('cloud:copied', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [&mark]).map_err(err)?;
    Ok(())
}

/// Lo mismo, dejando anotado si falló para enseñarlo en Ajustes.
pub(crate) fn cloud_sync_noting(conn: &Connection, db_path: &Path, force: bool) {
    let result = cloud_sync(conn, db_path, force);
    if let Err(e) = &result {
        eprintln!("[numo] no se pudo dejar la copia en la carpeta de la nube: {e}");
    }
    *CLOUD_ERROR.lock().unwrap_or_else(|e| e.into_inner()) = result.err();
}

/// Este equipo pasa a ser el que usa Numo: lo deja dicho en la carpeta de la nube
/// y sube su copia. Si la carpeta era de otro equipo, la copia de hoy que este
/// hubiera dejado no se pisa: se aparta con otro nombre.
pub(crate) fn take_over(conn: &Connection, db_path: &Path) -> Result<(), String> {
    let root = cloud_root(conn).ok_or("Este equipo no tiene carpeta en la nube")?;
    if !root.is_dir() {
        return Err(missing(&root));
    }
    let me = device_id(conn)?;
    if owner(&root).ok().flatten().is_some_and(|o| o.id != me) {
        let dir = root.join(CLOUD_COPIES);
        let today = dir.join(format!("numo-{}.db", today_utc()));
        if today.exists() {
            let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            fs::rename(&today, dir.join(format!("numo-{}-del-otro-equipo-{secs}.db", today_utc()))).map_err(err)?;
        }
    }
    claim(&root, &me)?;
    cloud_sync(conn, db_path, true)
}

#[tauri::command(async)]
pub(crate) fn cloud_claim(db: State<'_, Db>) -> CmdResult<()> {
    let conn = db.conn.lock().map_err(err)?;
    let result = take_over(&conn, &db.path);
    *CLOUD_ERROR.lock().map_err(err)? = result.clone().err();
    result
}

/// Clase de una copia por su nombre: `None` para las diarias
/// (`numo-2026-11-27.db`), la etiqueta para las demás
/// (`numo-2026-11-27-antes-de-restaurar-1764233640.db`). Lo que no siga el
/// patrón no es una copia automática y no se toca.
pub(crate) fn backup_class(name: &str) -> Option<Option<String>> {
    let stem = name.strip_prefix("numo-")?.strip_suffix(".db")?;
    let date = stem.get(..10)?;
    let ok_date = date.len() == 10 && date.chars().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == '-' } else { c.is_ascii_digit() });
    if !ok_date {
        return None;
    }
    let rest = &stem[10..];
    if rest.is_empty() {
        return Some(None);
    }
    let rest = rest.strip_prefix('-')?;
    let (label, secs) = rest.rsplit_once('-')?;
    if label.is_empty() || secs.is_empty() || !secs.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some(Some(label.to_owned()))
}

/// De las fechas de las copias diarias (`AAAA-MM-DD`), las que se conservan: las
/// 14 más recientes, la última de cada uno de los 12 últimos meses con copia y la
/// última de cada año.
pub(crate) fn kept_dailies(dates: &[String]) -> HashSet<String> {
    let mut sorted: Vec<&String> = dates.iter().collect();
    sorted.sort();
    sorted.reverse();
    let mut keep: HashSet<String> = sorted.iter().take(DAILY_KEPT).map(|d| (*d).clone()).collect();
    let (mut months, mut years) = (HashSet::new(), HashSet::new());
    for date in sorted {
        let (Some(month), Some(year)) = (date.get(..7), date.get(..4)) else {
            continue;
        };
        if !months.contains(month) && months.len() < MONTHLY_KEPT {
            months.insert(month.to_owned());
            keep.insert(date.clone());
        }
        if years.insert(year.to_owned()) {
            keep.insert(date.clone());
        }
    }
    keep
}

/// Borra las copias que sobran en una carpeta: de las diarias deja las que dice
/// `kept_dailies`; de las demás, las 10 últimas de cada clase (unas cuantas copias
/// «antes de restaurar» en un día no se llevan por delante las diarias).
pub(crate) fn prune_backups(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut groups: BTreeMap<Option<String>, Vec<(String, PathBuf)>> = Default::default();
    for e in entries.filter_map(Result::ok) {
        let name = e.file_name().to_string_lossy().into_owned();
        if let Some(class) = backup_class(&name) {
            groups.entry(class).or_default().push((name, e.path()));
        }
    }
    for (class, mut files) in groups {
        if class.is_none() {
            let dates: Vec<String> = files.iter().map(|(name, _)| sort_key(name).0).collect();
            let keep = kept_dailies(&dates);
            for (name, p) in files {
                if !keep.contains(&sort_key(&name).0) {
                    let _ = fs::remove_file(p);
                }
            }
            continue;
        }
        // Por fecha y, dentro de un día, por la marca de tiempo del nombre.
        files.sort_by(|a, b| sort_key(&a.0).cmp(&sort_key(&b.0)));
        let excess = files.len().saturating_sub(LABELLED_KEPT);
        for (_, p) in files.into_iter().take(excess) {
            let _ = fs::remove_file(p);
        }
    }
}

pub(crate) fn sort_key(name: &str) -> (String, u64) {
    let secs = name.strip_suffix(".db").and_then(|s| s.rsplit_once('-')).and_then(|(_, n)| n.parse().ok()).unwrap_or(0);
    (name.get(5..15).unwrap_or("").to_owned(), secs)
}

/// Guarda una copia completa de la base de datos donde elija el usuario.
#[tauri::command]
pub(crate) async fn export_backup(app: AppHandle, name: String) -> CmdResult<Option<String>> {
    let Some(target) = app.dialog().file().set_file_name(&name).blocking_save_file() else {
        return Ok(None);
    };
    let path = target.into_path().map_err(err)?;
    if path.exists() {
        fs::remove_file(&path).map_err(err)?;
    }
    let db = app.state::<Db>();
    let conn = db.conn.lock().map_err(err)?;
    write_shareable_copy(&conn, &path)?;
    Ok(Some(path.display().to_string()))
}

/// Copia completa de la base de datos para sacarla del equipo: sin las claves
/// (`secret:`) ni lo que es de este equipo (`cloud:`), que se quedan aquí. Se borran con `secure_delete` y se
/// reescribe el archivo, para que no queden en páginas libres. Si algo falla,
/// no se deja una copia a medias.
pub(crate) fn write_shareable_copy(conn: &Connection, path: &Path) -> Result<(), String> {
    conn.execute("VACUUM INTO ?1", [path.to_string_lossy().as_ref()])
        .map_err(err)?;
    let strip = || -> rusqlite::Result<()> {
        let copy = Connection::open(path)?;
        copy.execute_batch("PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON;")?;
        copy.execute("DELETE FROM meta WHERE key LIKE ?1 OR key LIKE 'cloud:%'", [format!("{SECRET_PREFIX}%")])?;
        copy.execute_batch("VACUUM;")
    };
    strip().map_err(|e| {
        let _ = fs::remove_file(path);
        err(e)
    })
}

/// Copia de seguridad inmediata, con etiqueta en el nombre, antes de algo delicado.
pub(crate) fn labelled_backup(conn: &Connection, db_path: &Path, label: &str) -> CmdResult<()> {
    let label: String = label.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(40).collect();
    let dir = local_copies(db_path).ok_or("Sin carpeta de datos")?;
    fs::create_dir_all(&dir).map_err(err)?;
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(err)?.as_secs();
    let label = if label.is_empty() { "copia".to_owned() } else { label };
    let file = dir.join(format!("numo-{}-{label}-{secs}.db", today_utc()));
    conn.execute("VACUUM INTO ?1", [file.to_string_lossy().as_ref()]).map_err(err)?;
    prune_backups(&dir);
    Ok(())
}

// ── Estado de las copias ────────────────────────────────────────────────────
// Unas copias que dejan de hacerse sin que nadie lo note no sirven: Ajustes
// enseña de cuándo es la última en cada sitio y por qué falló, si falló.

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BackupStatus {
    /// Fecha (`AAAA-MM-DD`) de la última copia diaria en este equipo.
    local_last: Option<String>,
    local_count: usize,
    local_error: Option<String>,
    /// Carpeta de las copias en la nube; nada si este equipo no tiene carpeta.
    cloud_dir: Option<String>,
    cloud_last: Option<String>,
    cloud_count: usize,
    cloud_error: Option<String>,
    /// La carpeta elegida ya no está donde estaba: movida, renombrada o sin bajar.
    cloud_missing: bool,
    /// El equipo que usa ahora la carpeta, si no es este: aquí no se sube nada
    /// hasta que el usuario diga que pasa a usar Numo en este.
    cloud_owner: Option<Owner>,
}

/// Fechas de las copias diarias de una carpeta, de la más antigua a la más reciente.
fn daily_dates(dir: &Path) -> Vec<String> {
    let mut dates: Vec<String> = fs::read_dir(dir)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| backup_class(n) == Some(None))
                .map(|n| sort_key(&n).0)
                .collect()
        })
        .unwrap_or_default();
    dates.sort();
    dates
}

/// Hace la copia de hoy si falta (la app puede llevar días abierta), pone al día
/// la de la nube si algo ha cambiado y dice cómo están las copias.
#[tauri::command(async)]
pub(crate) fn backup_status(db: State<'_, Db>, startup: State<'_, StartupError>, run: bool) -> CmdResult<BackupStatus> {
    let failed = startup.0.lock().map_err(err)?.is_some();
    let conn = db.conn.lock().map_err(err)?;
    if run && !failed {
        daily_backup(&conn, &db.path);
        cloud_sync_noting(&conn, &db.path, false);
    }
    let local = local_copies(&db.path).map(|d| daily_dates(&d)).unwrap_or_default();
    let cloud_dir = cloud_root(&conn).map(|r| r.join(CLOUD_COPIES));
    let cloud = cloud_dir.as_deref().map(daily_dates).unwrap_or_default();
    Ok(BackupStatus {
        local_last: local.last().cloned(),
        local_count: local.len(),
        local_error: LOCAL_ERROR.lock().map_err(err)?.clone(),
        cloud_dir: cloud_dir.map(|d| d.display().to_string()),
        cloud_last: cloud.last().cloned(),
        cloud_count: cloud.len(),
        cloud_error: CLOUD_ERROR.lock().map_err(err)?.clone(),
        cloud_missing: cloud_root(&conn).is_some_and(|r| !r.is_dir()),
        cloud_owner: other_owner(&conn),
    })
}

// ── Restaurar una copia ─────────────────────────────────────────────────────
// Sustituye la base de datos por una copia: una de las automáticas (de la carpeta
// `copias` de este equipo o de la de la nube) o una que el usuario guardó. Antes
// se guarda una copia de lo que hay.

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BackupFile {
    pub(crate) path: String,
    pub(crate) name: String,
    /// Segundos desde 1970 de la última modificación del archivo.
    pub(crate) modified: u64,
    pub(crate) bytes: u64,
    /// `local`: en este equipo. `cloud`: en la carpeta de la nube.
    pub(crate) place: &'static str,
}

fn copies_in(dir: &Path, place: &'static str) -> Vec<BackupFile> {
    let Ok(entries) = fs::read_dir(dir) else {
        return vec![];
    };
    entries
        .filter_map(Result::ok)
        .filter(|e| backup_class(&e.file_name().to_string_lossy()).is_some())
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            let modified = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
            Some(BackupFile {
                path: e.path().display().to_string(),
                name: e.file_name().to_string_lossy().into_owned(),
                modified,
                bytes: meta.len(),
                place,
            })
        })
        .collect()
}

/// Las copias de este equipo y las de la nube, de la más reciente a la más antigua
/// (por la fecha de su nombre, que no cambia al copiar el archivo).
#[tauri::command(async)]
pub(crate) fn backups_list(db: State<'_, Db>) -> CmdResult<Vec<BackupFile>> {
    let cloud = {
        let conn = db.conn.lock().map_err(err)?;
        cloud_root(&conn).map(|r| r.join(CLOUD_COPIES))
    };
    let mut out = local_copies(&db.path).map(|d| copies_in(&d, "local")).unwrap_or_default();
    if let Some(dir) = cloud {
        out.extend(copies_in(&dir, "cloud"));
    }
    out.sort_by(|a, b| sort_key(&b.name).cmp(&sort_key(&a.name)).then(a.place.cmp(b.place).reverse()));
    Ok(out)
}

/// Pide al usuario una copia guardada por él. Devuelve null si cancela.
#[tauri::command]
pub(crate) async fn backup_pick(app: AppHandle) -> CmdResult<Option<String>> {
    let picked = app.dialog().file().add_filter("Copia de Numo", &["db"]).blocking_pick_file();
    Ok(match picked {
        Some(p) => Some(p.into_path().map_err(err)?.display().to_string()),
        None => None,
    })
}

// Fuera del hilo de la ventana: copiar y comprobar una base de datos grande tarda.
#[tauri::command(async)]
pub(crate) fn restore_backup(db: State<'_, Db>, startup: State<'_, StartupError>, path: String) -> CmdResult<()> {
    let mut conn = db.conn.lock().map_err(err)?;
    let mut failed = startup.0.lock().map_err(err)?;
    // Si la app arrancó sin poder abrir la base de datos, la copia la sustituye
    // (la que no se abría se aparta, no se borra) y la app vuelve a funcionar.
    restore_from(&mut conn, &db.path, Path::new(&path), failed.is_some())?;
    *failed = None;
    Ok(())
}

/// Comprueba que el archivo es una base de datos de Numo sana y de una versión que esta app entiende.
pub(crate) fn check_backup(src: &Path) -> Result<(), String> {
    let bad = || "Ese archivo no es una copia de Numo".to_string();
    let conn = Connection::open_with_flags(src, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|_| bad())?;
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(|_| bad())?;
    if version < 1 {
        return Err(bad());
    }
    if version as usize > MIGRATIONS.len() {
        return Err("Esa copia es de una versión de Numo más nueva que esta. Actualiza la app y vuelve a intentarlo.".into());
    }
    let tables: i64 = conn
        .query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('accounts', 'assets', 'txs', 'meta')", [], |r| r.get(0))
        .map_err(|_| bad())?;
    if tables != 4 {
        return Err(bad());
    }
    let check: String = conn.query_row("PRAGMA quick_check", [], |r| r.get(0)).map_err(|_| bad())?;
    if check != "ok" {
        return Err("Esa copia está dañada y no se puede restaurar".into());
    }
    Ok(())
}

/// Sustituye la base de datos abierta en `conn` (archivo `db_path`) por la copia `src`.
/// Si algo falla antes del cambio, no se toca nada; si falla al cambiar, se vuelve a abrir la de antes.
///
/// Lo que es de este equipo y no de la copia se conserva: su identificador, su
/// carpeta de la nube y sus claves. Las claves que la copia trae y este equipo
/// no tiene se quedan (un equipo nuevo que recupera sus datos no tiene que volver
/// a ponerlas).
///
/// `recovering`: la base de datos de este equipo no se pudo abrir y `conn` es una
/// vacía en memoria. No hay nada que copiar antes, el archivo que no se abría se
/// aparta con otro nombre y, si la copia es una de las de este equipo, conserva
/// también su carpeta de la nube.
pub(crate) fn restore_from(conn: &mut Connection, db_path: &Path, src: &Path, recovering: bool) -> Result<(), String> {
    if !src.is_file() {
        return Err("No se encuentra esa copia".into());
    }
    if src.canonicalize().ok() == db_path.canonicalize().ok() {
        return Err("Ese archivo es la base de datos en uso, no una copia".into());
    }
    check_backup(src)?;
    if !recovering {
        labelled_backup(conn, db_path, "antes-de-restaurar")?;
    }
    let own_copy = local_copies(db_path).and_then(|d| d.canonicalize().ok()).zip(src.canonicalize().ok()).is_some_and(|(dir, file)| file.starts_with(dir));
    let keep_cloud = recovering && own_copy;

    // La copia se prepara aparte: se trae entera, se pone al día y recibe lo que es de este equipo.
    let staging = db_path.with_file_name("numo-restaurando.db");
    let _ = fs::remove_file(&staging);
    let prepare = || -> Result<(), String> {
        let source = Connection::open_with_flags(src, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
        source.execute("VACUUM INTO ?1", [staging.to_string_lossy().as_ref()]).map_err(err)?;
        drop(source);
        let mut next = Connection::open(&staging).map_err(err)?;
        next.execute_batch("PRAGMA foreign_keys = ON;").map_err(err)?;
        migrate(&mut next)?;
        let mut keep = conn.prepare("SELECT key, value FROM meta WHERE key LIKE 'secret:%' OR key LIKE 'cloud:%'").map_err(err)?;
        let rows: Vec<(String, String)> = keep.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(err)?.collect::<Result<_, _>>().map_err(err)?;
        let tx = next.transaction().map_err(err)?;
        if !keep_cloud {
            tx.execute("DELETE FROM meta WHERE key LIKE 'cloud:%'", []).map_err(err)?;
        }
        for (k, v) in &rows {
            tx.execute("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [k, v]).map_err(err)?;
        }
        tx.commit().map_err(err)
    };
    if let Err(e) = prepare() {
        let _ = fs::remove_file(&staging);
        return Err(e);
    }

    // Cambio: se cierra la base de datos (lo pendiente del WAL se consolida al cerrar) y la copia ocupa su sitio.
    let old = std::mem::replace(conn, Connection::open_in_memory().map_err(err)?);
    drop(old);
    if recovering && db_path.exists() {
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        fs::rename(db_path, db_path.with_file_name(format!("numo-no-se-abria-{secs}.db"))).map_err(err)?;
    }
    for ext in ["db-wal", "db-shm"] {
        let _ = fs::remove_file(db_path.with_extension(ext));
    }
    let swapped = fs::rename(&staging, db_path).map_err(err);
    *conn = open(db_path).map_err(err)?;
    install_audit(conn).map_err(err)?;
    swapped
}
