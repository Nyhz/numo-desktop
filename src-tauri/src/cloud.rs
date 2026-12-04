//! La carpeta de Numo en la nube: dónde está, qué equipo la usa y qué se deja en ella.

use std::{
    fs,
    hash::{BuildHasher, Hasher},
    path::{Path, PathBuf},
    process::Command,
};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::{backup::today_utc, err, CmdResult, Db};

// ── La carpeta de la nube ───────────────────────────────────────────────────
// Numo se usa en un solo equipo a la vez. Sus datos viven en la base de datos
// de ese equipo, y en una carpeta que elige el usuario (normalmente la de un
// servicio de nube) queda todo lo necesario para rehacer la app en otro:
//   copias/      copias de la base de datos (ver backup.rs); la de hoy se
//                renueva poco después de cada cambio
//   ejercicios/  el informe de cada ejercicio cerrado, en Excel
//   equipo.json  qué equipo usa Numo ahora
//   LEEME.txt    qué es cada cosa y cómo recuperar los datos
//
// `equipo.json` evita el único accidente posible con un solo equipo: abrir Numo
// en uno antiguo después de haber cambiado y que sus datos atrasados pisen las
// copias del nuevo. Solo escribe en la carpeta el equipo que figura en él; otro
// tiene que decir antes que pasa a ser él (ver `cloud_claim`).

/// Nombre de la carpeta que la app crea dentro de la que elige el usuario.
pub(crate) const CLOUD_FOLDER: &str = "numo-app";
/// Subcarpeta con las copias de la base de datos.
pub(crate) const CLOUD_COPIES: &str = "copias";
/// Subcarpeta con el informe de cada ejercicio cerrado.
pub(crate) const REPORTS: &str = "ejercicios";
/// Qué equipo usa Numo ahora.
pub(crate) const MARKER: &str = "equipo.json";

/// Lo que explica la carpeta a quien la abra dentro de unos años.
const README_NAME: &str = "LEEME.txt";
const README: &str = include_str!("../carpeta-LEEME.txt");

/// La carpeta que se usará dentro de la elegida: ella misma si ya es la de Numo
/// (se llama así o tiene sus copias o su `equipo.json`), o una subcarpeta «numo-app».
pub(crate) fn cloud_target(picked: &Path) -> PathBuf {
    let named = picked.file_name().is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(CLOUD_FOLDER));
    let used = picked.join(CLOUD_COPIES).is_dir() || picked.join(MARKER).is_file();
    if named || used { picked.to_path_buf() } else { picked.join(CLOUD_FOLDER) }
}

/// La carpeta de Numo en la nube, si este equipo tiene una.
pub(crate) fn cloud_root(conn: &Connection) -> Option<PathBuf> {
    let dir: String = conn.query_row("SELECT value FROM meta WHERE key = 'cloud:dir'", [], |r| r.get(0)).ok()?;
    (!dir.trim().is_empty()).then(|| PathBuf::from(dir))
}

/// Error cuando la carpeta elegida ya no está (la nube sin montar, o movida).
/// Nunca se vuelve a crear sola: aparecería vacía en otro sitio sin que nadie lo note.
pub(crate) fn missing(root: &Path) -> String {
    format!("No se encuentra la carpeta de Numo en la nube ({}). Si la has movido, vuelve a elegirla en Ajustes → Copia en la nube.", root.display())
}

/// Cómo se llama este equipo, para decir en cuál se usa Numo.
fn device_name() -> String {
    let run = |cmd: &str, args: &[&str]| {
        Command::new(cmd).args(args).output().ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned()).filter(|s| !s.is_empty())
    };
    let name = if cfg!(windows) {
        std::env::var("COMPUTERNAME").ok()
    } else if cfg!(target_os = "macos") {
        run("scutil", &["--get", "ComputerName"]).or_else(|| run("hostname", &[]))
    } else {
        run("hostname", &[])
    };
    name.map(|n| n.trim().trim_end_matches(".local").to_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| if cfg!(windows) { "PC con Windows" } else { "Mac" }.to_owned())
}

/// Identificador de esta instalación: se crea la primera vez y se queda en la
/// base de datos de este equipo (las copias de la nube viajan sin él).
pub(crate) fn device_id(conn: &Connection) -> Result<String, String> {
    if let Ok(id) = conn.query_row("SELECT value FROM meta WHERE key = 'cloud:device'", [], |r| r.get::<_, String>(0)) {
        if !id.trim().is_empty() {
            return Ok(id);
        }
    }
    // Sin dependencias: dos tiradas del generador con el que la biblioteca estándar siembra sus tablas.
    let roll = || std::collections::hash_map::RandomState::new().build_hasher().finish();
    let id = format!("{:016x}{:016x}", roll(), roll());
    conn.execute("INSERT INTO meta (key, value) VALUES ('cloud:device', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [&id]).map_err(err)?;
    Ok(id)
}

/// El equipo que figura en `equipo.json`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct Owner {
    pub(crate) id: String,
    pub(crate) name: String,
    /// Día (`AAAA-MM-DD`) desde el que Numo se usa en ese equipo.
    pub(crate) since: String,
}

/// Qué equipo usa la carpeta: nadie todavía (`None`) o el que diga `equipo.json`.
/// Si el archivo está pero no se puede leer, es un error: mejor no escribir que
/// pisar las copias de otro equipo.
pub(crate) fn owner(root: &Path) -> Result<Option<Owner>, String> {
    let path = root.join(MARKER);
    if !path.exists() {
        return Ok(None);
    }
    let text = fs::read_to_string(&path).map_err(|e| format!("No se puede leer {MARKER} en la carpeta de la nube: {e}"))?;
    serde_json::from_str::<Owner>(&text).map(Some).map_err(|_| format!("{MARKER}, en la carpeta de la nube, no se entiende (¿a medio sincronizar?)."))
}

/// Deja dicho en la carpeta que Numo se usa ahora en este equipo.
pub(crate) fn claim(root: &Path, id: &str) -> Result<(), String> {
    if !root.is_dir() {
        return Err(missing(root));
    }
    let me = Owner { id: id.to_owned(), name: device_name(), since: today_utc() };
    let tmp = root.join(format!(".{MARKER}.tmp"));
    fs::write(&tmp, serde_json::to_string_pretty(&me).map_err(err)?).map_err(err)?;
    fs::rename(&tmp, root.join(MARKER)).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        err(e)
    })?;
    write_readme(root);
    Ok(())
}

/// Deja en la carpeta la explicación de qué hay en ella, si falta o es de otra versión.
pub(crate) fn write_readme(root: &Path) {
    let path = root.join(README_NAME);
    if fs::read_to_string(&path).is_ok_and(|text| text == README) {
        return;
    }
    let _ = fs::write(path, README);
}

#[tauri::command]
pub(crate) async fn cloud_pick_dir(app: AppHandle) -> CmdResult<Option<String>> {
    let Some(picked) = app.dialog().file().blocking_pick_folder() else {
        return Ok(None);
    };
    let dir = cloud_target(&picked.into_path().map_err(err)?);
    fs::create_dir_all(&dir).map_err(|e| format!("No se pudo crear la carpeta: {e}"))?;
    Ok(Some(dir.display().to_string()))
}

/// Guarda en la carpeta de la nube el informe de un ejercicio cerrado (un Excel).
/// Devuelve dónde quedó, o nada si este equipo no tiene carpeta o no es el que la usa.
#[tauri::command(async)]
pub(crate) fn archive_report(db: State<'_, Db>, name: String, bytes: Vec<u8>) -> CmdResult<Option<String>> {
    let root = {
        let conn = db.conn.lock().map_err(err)?;
        let Some(root) = cloud_root(&conn) else {
            return Ok(None);
        };
        if !root.is_dir() {
            return Err(missing(&root));
        }
        if owner(&root)?.is_some_and(|o| device_id(&conn).is_ok_and(|me| me != o.id)) {
            return Ok(None);
        }
        root
    };
    write_report(&root, &name, &bytes).map(|p| Some(p.display().to_string()))
}

pub(crate) fn write_report(root: &Path, name: &str, bytes: &[u8]) -> CmdResult<PathBuf> {
    let plain = name.strip_suffix(".xlsx").is_some_and(|stem| !stem.is_empty() && stem.len() <= 80 && stem.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
    if !plain {
        return Err(format!("Nombre de archivo no válido: {name}"));
    }
    if !root.is_dir() {
        return Err(missing(root));
    }
    let dir = root.join(REPORTS);
    fs::create_dir_all(&dir).map_err(err)?;
    let tmp = dir.join(format!(".{name}.tmp"));
    fs::write(&tmp, bytes).map_err(err)?;
    let target = dir.join(name);
    fs::rename(&tmp, &target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        err(e)
    })?;
    Ok(target)
}
