//! Núcleo nativo de Numo.
//!
//! Hace solo tres cosas que la interfaz no puede hacer por sí misma:
//! guardar en SQLite, pedir datos de mercado por HTTPS y escribir archivos.
//! Toda la lógica de cartera vive en TypeScript (carpeta `shared/`).
//!
//! - `db`: abrir la base de datos, migraciones y las órdenes de lectura y escritura.
//! - `backup`: copias de seguridad y restauración.
//! - `net`: peticiones a los servidores de datos de mercado.
//! - `cloud`: la carpeta de la nube, donde quedan las copias para seguir en otro equipo.
//! - `update`: versiones nuevas de la app.

mod backup;
mod cloud;
mod db;
mod net;
#[cfg(test)]
mod tests;
mod update;

use std::{fs, path::PathBuf, sync::Mutex};

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Manager, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_window_state::StateFlags;

use backup::{backup_pick, backup_status, backups_list, cloud_claim, export_backup, restore_backup};
use cloud::{archive_report, cloud_pick_dir};
use db::{adopt_legacy_data, db_batch, db_query, init_db, install_audit, migrate};
use net::http_get;
use update::{check_update, install_update, open_releases};

struct Db {
    conn: Mutex<Connection>,
    path: PathBuf,
}

type CmdResult<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// Pide al usuario dónde guardar y escribe el archivo. Devuelve la ruta, o nada si cancela.
#[tauri::command]
async fn save_file(app: AppHandle, name: String, bytes: Vec<u8>) -> CmdResult<Option<String>> {
    let Some(target) = app.dialog().file().set_file_name(&name).blocking_save_file() else {
        return Ok(None);
    };
    let path = target.into_path().map_err(err)?;
    fs::write(&path, bytes).map_err(err)?;
    Ok(Some(path.display().to_string()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: String,
    db_path: String,
    smoke: bool,
}

/// Por qué no se pudo abrir la base de datos al arrancar, si no se pudo.
/// Deja de haberlo si desde la pantalla de error se restaura una copia.
struct StartupError(Mutex<Option<String>>);

#[tauri::command]
fn startup_error(state: State<'_, StartupError>) -> Option<String> {
    state.0.lock().ok().and_then(|e| e.clone())
}

#[tauri::command]
fn app_info(app: AppHandle, db: State<'_, Db>) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        db_path: db.path.display().to_string(),
        smoke: std::env::var_os("NUMO_SMOKE").is_some(),
    }
}

/// Solo para la prueba de humo: imprime el resultado y cierra la app.
#[tauri::command]
fn smoke_done(app: AppHandle, ok: bool, report: String) {
    if std::env::var_os("NUMO_SMOKE").is_none() {
        return;
    }
    println!("[numo-smoke] {}\n{report}", if ok { "OK" } else { "FALLO" });
    app.exit(if ok { 0 } else { 1 });
}

/// Lo que se recuerda de la ventana entre sesiones.
const WINDOW_STATE: StateFlags = StateFlags::SIZE.union(StateFlags::POSITION).union(StateFlags::MAXIMIZED).union(StateFlags::FULLSCREEN);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();
    // Una sola Numo a la vez: dos sobre la misma base de datos se pisarían las
    // ediciones. Abrirla otra vez trae al frente la ventana que ya está abierta.
    // Tiene que ser el primer plugin. Con otra carpeta de datos (pruebas) no aplica.
    if std::env::var_os("NUMO_DATA_DIR").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.webview_windows().values().next() {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }));
    }
    builder
        // La ventana se abre donde y como se cerró. Solo sitio, tamaño y si estaba
        // maximizada o a pantalla completa: la barra de título es siempre la nuestra.
        // Si está visible no lo decide el plugin: se enseña siempre, en `setup`.
        .plugin({
            let state = tauri_plugin_window_state::Builder::default().with_state_flags(WINDOW_STATE);
            // Con otra carpeta de datos (pruebas), otra ventana guardada: no mueve la de verdad.
            if std::env::var_os("NUMO_DATA_DIR").is_some() { state.with_filename(".window-state-pruebas.json") } else { state }.build()
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // La ventana nace oculta (`visible: false` en tauri.conf.json) y se enseña aquí,
            // cuando el plugin ya la ha puesto en su sitio: si naciera visible se la vería
            // un instante en el sitio por defecto antes de saltar al guardado.
            if let Some(window) = app.get_webview_window("main") {
                window.show()?;
                let _ = window.set_focus();
            }
            // NUMO_DATA_DIR permite probar sin tocar los datos reales.
            let dir = match std::env::var_os("NUMO_DATA_DIR") {
                Some(d) => PathBuf::from(d),
                None => {
                    let dir = app.path().app_data_dir()?;
                    adopt_legacy_data(&dir);
                    dir
                }
            };
            // La prueba de humo usa una carpeta de nube de mentira, que tiene que existir.
            if std::env::var_os("NUMO_SMOKE").is_some() {
                let _ = fs::create_dir_all(dir.join("nube-prueba"));
            }
            // Si la base de datos no se abre, la app arranca igualmente para explicarlo
            // (con una base vacía en memoria que la interfaz no llega a usar).
            match init_db(&dir) {
                Ok(db) => {
                    app.manage(db);
                    app.manage(StartupError(Mutex::new(None)));
                }
                Err(e) => {
                    let mut conn = Connection::open_in_memory()?;
                    migrate(&mut conn)?;
                    install_audit(&conn)?;
                    app.manage(Db { conn: Mutex::new(conn), path: dir.join("numo.db") });
                    app.manage(StartupError(Mutex::new(Some(format!(
                        "{e}\n\nBase de datos: {}\nCopias de seguridad: {}",
                        dir.join("numo.db").display(),
                        dir.join("copias").display()
                    )))));
                }
            }
            Ok(())
        })
        // Al cerrar, la copia de la nube se pone al día con lo último que se haya
        // cambiado: si este equipo no vuelve a encenderse, no se pierde nada.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { .. } = event {
                let (db, failed) = (window.state::<Db>(), window.state::<StartupError>());
                if failed.0.lock().is_ok_and(|e| e.is_none()) && std::env::var_os("NUMO_SMOKE").is_none() {
                    if let Ok(conn) = db.conn.try_lock() {
                        backup::cloud_sync_noting(&conn, &db.path, false);
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            db_query,
            db_batch,
            http_get,
            save_file,
            export_backup,
            app_info,
            startup_error,
            cloud_pick_dir,
            cloud_claim,
            backup_status,
            backups_list,
            archive_report,
            backup_pick,
            restore_backup,
            open_releases,
            check_update,
            install_update,
            smoke_done
        ])
        .run(tauri::generate_context!())
        .expect("no se pudo iniciar Numo");
}
